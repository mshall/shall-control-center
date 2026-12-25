// P0-BRAND-TOKENS — single-source regression for the VANTHOR runtime palette.
//
// Canonical definition: packages/shall-product/src/designSystemTokens.js
//   BRAND_PALETTE (four approved inks) + COLOR_PALETTES (18 runtime roles per theme).
// Derived consumers checked here:
//   1. apps/local-runtime/src/v3-style.css — exact output of designTokenCss.js,
//      embedded between the generated-bridge markers; no hand-written override.
//   2. brand/vanthor/design-tokens.json — color.semantic mirrors COLOR_PALETTES
//      key-for-key and value-for-value; color.palette is the four approved inks.
//
// The gate compares the ACTUAL runtime CSS custom properties (parsed from the
// generated light/dark blocks) with the canonical token object and the brand
// JSON mirror, and its negative control proves a mutated value is rejected.
// It also pins the light signal inks to their AA-deepened derivation and checks
// the out-of-contract high-contrast token block still clears WCAG AA.
//
// Always runs; no browser, network, credentials or live data.
//
// Source map: docs/implementation/workstreams/p0-brand-token-single-source.md

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BRAND_PALETTE,
  COLOR_PALETTES,
  DESIGN_TOKENS,
  STATUS_COLORS,
  STATUS_KEYS,
  auditDesignSystem,
  auditDesignSystemContrast,
  evaluateWcagContrast,
} from '../../../packages/shall-product/src/designSystemTokens.js';
import { generateDesignTokenCss } from '../../../packages/shall-product/src/designTokenCss.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CSS_PATH = resolve(REPO_ROOT, 'apps/local-runtime/src/v3-style.css');
const TOKENS_JSON_PATH = resolve(REPO_ROOT, 'brand/vanthor/design-tokens.json');
const css = readFileSync(CSS_PATH, 'utf8');
const brandTokens = JSON.parse(readFileSync(TOKENS_JSON_PATH, 'utf8'));
const themes = ['light', 'dark'];

const BEGIN = '/* ===== BEGIN GENERATED design-token bridge (designTokenCss.js from DESIGN_TOKENS; SW-394/SW-406) — DO NOT EDIT BY HAND ===== */';
const END = '/* ===== END GENERATED design-token bridge (regenerate from designTokenCss.js; drift test: v10-p101-token-integration.test.js) ===== */';

const kebab = (role) => role.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([a-zA-Z])(\d)/g, '$1-$2').toLowerCase();
const cssVarForRole = (role) => `--shall-color-${kebab(role)}`;
const norm = (value) => String(value ?? '').trim().toUpperCase();

/** Parse `--name: value;` custom-property declarations from one CSS rule body. */
function parseCustomProps(body) {
  const out = new Map();
  const clean = body.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const part of clean.split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    if (name.startsWith('--')) out.set(name, part.slice(i + 1).trim());
  }
  return out;
}

/** Brace-matched body of the first rule starting at `marker` at/after `from`. */
function ruleBody(text, marker, from = 0) {
  const at = text.indexOf(marker, from);
  assert.ok(at >= 0, `CSS rule found: ${JSON.stringify(marker)}`);
  const open = text.indexOf('{', at);
  assert.ok(open >= 0, `CSS rule opens: ${JSON.stringify(marker)}`);
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') { depth -= 1; if (depth === 0) return text.slice(open + 1, i); }
  }
  throw new Error(`unbalanced CSS block: ${marker}`);
}

function generatedBridge(cssText) {
  const begin = cssText.indexOf(BEGIN);
  const end = cssText.indexOf(END);
  assert.ok(begin >= 0 && end > begin, 'v3-style.css carries the generated bridge markers');
  assert.equal(cssText.indexOf(BEGIN, begin + 1), -1, 'exactly one generated bridge');
  return cssText.slice(begin + BEGIN.length, end).trim();
}

/** Actual runtime palette: generated light + dark blocks -> { light: Map, dark: Map }. */
function runtimePaletteFromCss(cssText) {
  const begin = cssText.indexOf(BEGIN);
  const light = parseCustomProps(ruleBody(cssText, '\n:root {', begin));
  const dark = parseCustomProps(ruleBody(cssText, '\n:root[data-theme="dark"] {', begin));
  return { light, dark };
}

/**
 * Compare three records of the same palette: canonical DESIGN_TOKENS.colors,
 * the brand JSON mirror, and the generated runtime CSS custom properties.
 * Returns every disagreement; an empty array means no drift.
 */
function paletteDrift(colors, jsonSemantic, runtimePalette) {
  const drift = [];
  for (const theme of themes) {
    const roles = new Set([
      ...Object.keys(colors[theme] || {}),
      ...Object.keys(jsonSemantic[theme] || {}),
      ...Object.keys(COLOR_PALETTES[theme]).filter((role) => runtimePalette[theme].has(cssVarForRole(role))),
    ]);
    for (const role of roles) {
      const canonical = colors[theme]?.[role];
      const mirror = jsonSemantic[theme]?.[role];
      const runtime = runtimePalette[theme].get(cssVarForRole(role));
      if (canonical === undefined || norm(mirror) !== norm(canonical)) {
        drift.push({ theme, role, source: 'brand/vanthor/design-tokens.json', expected: canonical, observed: mirror });
      }
      if (canonical === undefined || norm(runtime) !== norm(canonical)) {
        drift.push({ theme, role, source: 'v3-style.css generated --shall-color-*', expected: canonical, observed: runtime });
      }
      if (canonical !== undefined && norm(mirror) !== norm(runtime)) {
        drift.push({ theme, role, source: 'json vs runtime', expected: mirror, observed: runtime });
      }
    }
  }
  return drift;
}

function parseHex(hex) {
  assert.match(hex, /^#[0-9A-Fa-f]{6}$/);
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
}
/** Deterministic sRGB mix used to derive the non-ink brand roles (matches Chromium's 8-bit result). */
function srgbMix(from, into, fromPercent) {
  const a = parseHex(from);
  const b = parseHex(into);
  const w = fromPercent / 100;
  return `#${a.map((channel, i) => Math.round(channel * w + b[i] * (1 - w)).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

test('P0-BRAND-TOKENS: four approved inks, Vanthor-derived semantic roles and one canonical palette', () => {
  assert.deepEqual(BRAND_PALETTE, {
    obsidian: '#141614', warmIvory: '#F4F3EF', graphite: '#292B32', platinum: '#DADCE5',
  });
  assert.equal(DESIGN_TOKENS.colors, COLOR_PALETTES);
  for (const theme of themes) {
    assert.deepEqual(Object.keys(COLOR_PALETTES[theme]).sort(), [
      'accent', 'accentHover', 'accentInk', 'accentSoft', 'bg', 'blue', 'borderControl', 'green',
      'line', 'lineStrong', 'muted', 'orange', 'red', 'surface', 'surface2', 'surface3', 'text', 'warm',
    ]);
    for (const value of Object.values(COLOR_PALETTES[theme])) assert.match(value, /^#[0-9A-F]{6}$/, `${theme} palette value is a 6-digit hex`);
  }
  const light = COLOR_PALETTES.light;
  const dark = COLOR_PALETTES.dark;
  // Brand roles come only from the four approved inks or ink mixes.
  assert.equal(light.bg, BRAND_PALETTE.warmIvory);
  assert.equal(light.surface, BRAND_PALETTE.platinum);
  assert.equal(light.text, BRAND_PALETTE.obsidian);
  assert.equal(light.muted, BRAND_PALETTE.graphite);
  assert.equal(light.accent, BRAND_PALETTE.obsidian);
  assert.equal(light.accentInk, BRAND_PALETTE.warmIvory);
  assert.equal(dark.bg, BRAND_PALETTE.obsidian);
  assert.equal(dark.surface, BRAND_PALETTE.graphite);
  assert.equal(dark.text, BRAND_PALETTE.warmIvory);
  assert.equal(dark.muted, BRAND_PALETTE.platinum);
  assert.equal(dark.accent, BRAND_PALETTE.warmIvory);
  assert.equal(dark.accentInk, BRAND_PALETTE.obsidian);
  // Derived roles equal their documented sRGB ink mixes.
  assert.equal(light.surface2, srgbMix(BRAND_PALETTE.platinum, BRAND_PALETTE.obsidian, 88));
  assert.equal(light.surface3, srgbMix(BRAND_PALETTE.platinum, BRAND_PALETTE.obsidian, 78));
  assert.equal(light.line, srgbMix(BRAND_PALETTE.graphite, BRAND_PALETTE.warmIvory, 20));
  assert.equal(light.lineStrong, srgbMix(BRAND_PALETTE.graphite, BRAND_PALETTE.warmIvory, 42));
  assert.equal(dark.surface2, srgbMix(BRAND_PALETTE.graphite, BRAND_PALETTE.platinum, 88));
  assert.equal(dark.surface3, srgbMix(BRAND_PALETTE.graphite, BRAND_PALETTE.platinum, 78));
  assert.equal(dark.line, srgbMix(BRAND_PALETTE.platinum, BRAND_PALETTE.graphite, 20));
  assert.equal(dark.lineStrong, srgbMix(BRAND_PALETTE.platinum, BRAND_PALETTE.graphite, 45));
  // Light functional signal inks: 55% signal seed + 45% Obsidian, deepened for AA
  // on the approved Platinum-derived surface-2/surface-3. Dark signals unchanged.
  for (const [role, seed] of Object.entries({ green: '#0B6B3A', red: '#A11D1D', orange: '#9A4A0C', blue: '#075985' })) {
    assert.equal(light[role], srgbMix(seed, BRAND_PALETTE.obsidian, 55), `light ${role} derived from its signal seed`);
  }
  assert.deepEqual(
    { green: dark.green, red: dark.red, orange: dark.orange, blue: dark.blue },
    { green: '#8FDFAC', red: '#FFB1B1', orange: '#FFC091', blue: '#B7E4FF' },
  );
  // No pre-Vanthor palette literal survives in the canonical palette.
    // (warm stays #D7A25C/#E8B779 and the dark signal inks stay unchanged; they
  // are preserved functional semantics, not pre-Vanthor brand-role values.)
  const forbidden = ['#f5f1e9', '#fffdf8', '#eee8dd', '#e5ddcf', '#29231c', '#6b6055', '#e2d8c9', '#cfc2af', '#877763', '#963d1e', '#7f3217', '#fffaf5', '#f2ded2', '#0b6b3a', '#a11d1d', '#9a4a0c', '#075985', '#171512', '#211e1a', '#2a2620', '#353028', '#f1e9dc', '#b5a796', '#373129', '#4b4339', '#948a7d', '#e08a61', '#ee9b74', '#1b110b', '#34261f'];
  const serialized = JSON.stringify(COLOR_PALETTES).toLowerCase();
  for (const oldValue of forbidden) assert.equal(serialized.includes(oldValue), false, `pre-Vanthor literal ${oldValue} is gone from COLOR_PALETTES`);
  // Contrast contract: the frozen self-audit stays green and light signals clear
  // AA on every canonical light background (not just the old light surfaces).
  assert.equal(auditDesignSystem().ok, true);
  assert.equal(auditDesignSystemContrast().ok, true);
  assert.equal(auditDesignSystemContrast().total, 152);
  for (const role of ['green', 'red', 'orange', 'blue']) {
    for (const bg of ['bg', 'surface', 'surface2', 'surface3', 'accentSoft']) {
      const evaluation = evaluateWcagContrast(light[role], light[bg], { kind: 'text' });
      assert.equal(evaluation.passes, true, `light ${role} on ${bg}: ${evaluation.ratio}`);
    }
  }
});

test('P0-BRAND-TOKENS: brand/vanthor/design-tokens.json mirrors the canonical palette exactly (no surface/surfaceAlt drift)', () => {
  assert.deepEqual(brandTokens.color.palette, BRAND_PALETTE);
  assert.deepEqual(brandTokens.color.semantic, DESIGN_TOKENS.colors);
  assert.equal(brandTokens.canonicalSource, 'packages/shall-product/src/designSystemTokens.js#COLOR_PALETTES');
  // Surface roles agree with runtime --shall-color-surface in both themes.
  assert.equal(brandTokens.color.semantic.light.surface, '#DADCE5');
  assert.equal(brandTokens.color.semantic.dark.surface, '#292B32');
  assert.notEqual(brandTokens.color.semantic.light.surface, brandTokens.color.semantic.light.bg);
  assert.notEqual(brandTokens.color.semantic.dark.surface, brandTokens.color.semantic.dark.bg);
  // Independent status palette stays independent of the four brand inks.
  const inks = new Set(Object.values(BRAND_PALETTE));
  for (const theme of themes) for (const value of Object.values(brandTokens.status[theme])) assert.equal(inks.has(value), false);
});

test('P0-BRAND-TOKENS: generated runtime CSS custom props, canonical tokens and JSON mirror agree; drift is rejected', () => {
  const artifact = generateDesignTokenCss();
  assert.equal(generatedBridge(css), artifact.css.trim(), 'v3-style.css embeds the exact generator output for the canonical palette');
  const runtime = runtimePaletteFromCss(css);

  // Every canonical role is defined exactly once per generated theme block and
  // equals the canonical value from both DESIGN_TOKENS and design-tokens.json.
  for (const theme of themes) {
    for (const [role, value] of Object.entries(DESIGN_TOKENS.colors[theme])) {
      assert.equal(runtime[theme].get(cssVarForRole(role)), value, `${theme} runtime ${cssVarForRole(role)} equals DESIGN_TOKENS.colors.${theme}.${role}`);
    }
  }
  assert.deepEqual(paletteDrift(DESIGN_TOKENS.colors, brandTokens.color.semantic, runtime), [], 'no drift between canonical tokens, JSON mirror and actual runtime CSS');

  // No duplicate palette definitions: each --shall-color-<role> appears exactly
  // twice in the whole stylesheet (generated light + generated dark).
  for (const role of Object.keys(DESIGN_TOKENS.colors.light)) {
    const count = (css.match(new RegExp(`${cssVarForRole(role).replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\s*:`, 'g')) || []).length;
    assert.equal(count, 2, `${cssVarForRole(role)} is declared only in the generated light+dark blocks`);
  }
  const tail = css.slice(css.indexOf(END));
  assert.equal(/--shall-color-[a-z0-9-]+\s*:\s*#/i.test(tail), false, 'no hand-written --shall-color-* literal override after the generated bridge');
  assert.equal(/Vanthor monochrome brand palette/.test(css), false, 'the redundant Vanthor override block is removed');
  // The generated bridge carries no pre-Vanthor palette literal either.
  const bridgeLower = generatedBridge(css).toLowerCase();
  for (const oldValue of ['#f5f1e9', '#fffdf8', '#963d1e', '#e08a61', '#171512', '#211e1a', '#eee8dd', '#e5ddcf', '#29231c']) {
    assert.equal(bridgeLower.includes(oldValue), false, `generated bridge no longer contains pre-Vanthor literal ${oldValue}`);
  }
  // Legacy light/dark short names still alias the generated vars (no UI break).
  for (const marker of ['\n:root {\n  color-scheme: light;', '\n[data-theme="dark"] {\n  color-scheme: dark;']) {
    const block = ruleBody(css, marker);
    assert.match(block, /--bg:\s*var\(--shall-color-bg\);/);
    assert.match(block, /--surface:\s*var\(--shall-color-surface\);/);
    assert.match(block, /--text:\s*var\(--shall-color-text\);/);
    assert.match(block, /--accent:\s*var\(--shall-color-accent\);/);
  }
  // Status + functional semantics are preserved through the canonical bridge.
  for (const theme of themes) {
    for (const key of STATUS_KEYS) {
      const prefix = `--shall-status-${key.replace(/_/g, '-')}-`;
      assert.equal(runtime[theme].get(`${prefix}foreground`), STATUS_COLORS[theme][key].foreground);
      assert.equal(runtime[theme].get(`${prefix}background`), STATUS_COLORS[theme][key].background);
      assert.equal(runtime[theme].get(`${prefix}border`), STATUS_COLORS[theme][key].border);
    }
  }

  // Negative control: the comparator rejects a one-channel drift in any of the
  // three records (canonical tokens, brand JSON, runtime CSS).
  const mutatedColors = structuredClone(DESIGN_TOKENS.colors);
  mutatedColors.light.bg = '#F4F3EE';
  assert.ok(paletteDrift(mutatedColors, brandTokens.color.semantic, runtime).some((d) => d.theme === 'light' && d.role === 'bg'), 'canonical-token drift is detected');
  const mutatedJson = structuredClone(brandTokens.color.semantic);
  mutatedJson.dark.surface = brandTokens.color.semantic.dark.bg;
  assert.ok(paletteDrift(DESIGN_TOKENS.colors, mutatedJson, runtime).some((d) => d.theme === 'dark' && d.role === 'surface'), 'JSON-mirror drift is detected');
  const mutatedRuntime = { light: new Map(runtime.light), dark: new Map(runtime.dark) };
  mutatedRuntime.light.set('--shall-color-surface', '#FFFFFF');
  assert.ok(paletteDrift(DESIGN_TOKENS.colors, brandTokens.color.semantic, mutatedRuntime).some((d) => d.theme === 'light' && d.role === 'surface'), 'runtime CSS drift is detected');
});

test('P0-BRAND-TOKENS: light, dark and high-contrast theme tokens stay consistent and AA', () => {
  // The high-contrast / midnight blocks remain literal out-of-contract themes
  // (documented W387-F7 residual); this gate proves high-contrast is complete
  // and accessible after the palette rebase, and that it is not overwritten by
  // the generated light palette.
  const hc = parseCustomProps(ruleBody(css, '[data-theme="high-contrast"] {'));
  assert.equal(hc.get('--bg'), '#000000');
  assert.equal(hc.get('--text'), '#ffffff');
  assert.match(ruleBody(css, '[data-theme="high-contrast"] {'), /color-scheme:\s*dark/);
  const hcRoles = {
    bg: hc.get('--bg'), surface: hc.get('--surface'), surface2: hc.get('--surface-2'), surface3: hc.get('--surface-3'),
    text: hc.get('--text'), muted: hc.get('--muted'), line: hc.get('--line'), lineStrong: hc.get('--line-strong'),
    accent: hc.get('--accent'), accentHover: hc.get('--accent-hover'), accentInk: hc.get('--accent-ink'), accentSoft: hc.get('--accent-soft'),
    warm: hc.get('--warm'), green: hc.get('--green'), red: hc.get('--red'), orange: hc.get('--orange'), blue: hc.get('--blue'),
  };
  for (const [role, value] of Object.entries(hcRoles)) assert.match(String(value), /^#[0-9a-fA-F]{6}$/, `high-contrast --${role} is a literal 6-digit hex`);
  for (const role of ['text', 'muted', 'accent', 'green', 'red', 'orange', 'blue']) {
    for (const bg of ['bg', 'surface', 'surface2', 'surface3', 'accentSoft']) {
      assert.equal(evaluateWcagContrast(hcRoles[role], hcRoles[bg], { kind: 'text' }).passes, true, `high-contrast ${role} on ${bg}`);
    }
  }
  for (const [fg, bg] of [['accentInk', 'accent'], ['accentInk', 'accentHover']]) {
    assert.equal(evaluateWcagContrast(hcRoles[fg], hcRoles[bg], { kind: 'text' }).passes, true, `high-contrast ${fg} on ${bg}`);
  }
  for (const bg of ['bg', 'surface', 'surface2', 'surface3']) {
    assert.equal(evaluateWcagContrast(hcRoles.accent, hcRoles[bg], { kind: 'nonText' }).passes, true, `high-contrast focus ${bg}`);
  }
  assert.match(css, /\[data-theme="midnight"\], \[data-theme="high-contrast"\] \{[^}]*--shall-focus-ring:\s*2px solid var\(--accent\);/);
  // Light and dark generated themes are the two canonical token sets; they must
  // differ on canvas/surface/text roles (a duplicated light palette is drift).
  for (const role of ['bg', 'surface', 'text', 'muted', 'accent']) assert.notEqual(COLOR_PALETTES.light[role], COLOR_PALETTES.dark[role], `${role} differs between light and dark`);
});

test('P0-BRAND-TOKENS: /api/v1/brand default colours derive from the canonical palette (no literal copy)', async () => {
  const { loadBrand } = await import('../src/brand.js');
  const brand = loadBrand(resolve(REPO_ROOT, 'apps/local-runtime/test/.p0-brand-token-no-such-dir'));
  for (const theme of themes) {
    const c = DESIGN_TOKENS.colors[theme];
    assert.equal(brand.colors[theme].background, c.bg);
    assert.equal(brand.colors[theme].surface, c.surface);
    assert.equal(brand.colors[theme].primary, c.accent);
    assert.equal(brand.colors[theme].accent, c.accent);
    assert.equal(brand.colors[theme].text, c.text);
    assert.equal(brand.colors[theme].muted, c.muted);
    assert.equal(brand.colors[theme].border, c.surface);
  }
  // Existing runtime brand override behaviour is preserved (not a token change).
  assert.equal(typeof loadBrand, 'function');
});
