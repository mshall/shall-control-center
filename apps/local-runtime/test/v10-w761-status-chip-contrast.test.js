// W761-F1 — Vanthor light status-chip contrast regression (WCAG AA 4.5:1).
//
// The live browser lane measured the light-theme Vanthor Platinum surface
// (the approved --shall-color-surface override) dropping small status text
// below AA: .badge.green 4.22, .badge.orange 4.01, help honesty chips 3.3-3.6.
// This always-on test parses the REAL v3-style.css tokens/rules, evaluates the
// same sRGB color-mix + alpha compositing the browser does, and computes the
// WCAG relative-luminance contrast for every status chip in light AND dark.
// No browser, network, credentials or live data.
//
// It also pins the approved Vanthor palette identity (surface token + signal
// tones unchanged) and the nine generated semantic status token pairs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');

// ---------------------------------------------------------------------------
// Tiny CSS helpers: flat-rule scan, block extraction, custom property maps.
// ---------------------------------------------------------------------------
function blockFrom(css, openIndex) {
  assert.equal(css[openIndex], '{', 'block starts at {');
  let depth = 0;
  for (let i = openIndex; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') { depth -= 1; if (depth === 0) return css.slice(openIndex + 1, i); }
  }
  throw new Error('unbalanced CSS block');
}
function blockContaining(css, marker) {
  const at = css.indexOf(marker);
  assert.ok(at >= 0, `CSS marker present: ${marker.slice(0, 60)}`);
  return blockFrom(css, css.lastIndexOf('{', at));
}
function parseDecls(body) {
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
function flatRules(css) {
  const out = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.push({ selector: m[1].trim(), body: m[2] });
  return out;
}
const RULES = flatRules(CSS);
function rulesFor(selector) {
  return RULES.filter((rule) => rule.selector.includes(selector));
}
function propOf(body, name) {
  const m = body.match(new RegExp('(?:^|;)\\s*' + name + '\\s*:\\s*([^;]+)'));
  return m ? m[1].trim() : null;
}

// ---------------------------------------------------------------------------
// Theme token maps (generated bridge -> legacy aliases -> Vanthor overrides).
// ---------------------------------------------------------------------------
const BRIDGE_START = CSS.indexOf('/* ===== BEGIN GENERATED design-token bridge');
assert.ok(BRIDGE_START >= 0, 'generated bridge BEGIN marker present');
const BRIDGE_LIGHT = parseDecls(blockFrom(CSS, CSS.indexOf('{', BRIDGE_START)));
const BRIDGE_DARK = parseDecls(blockContaining(CSS, '--shall-color-bg: #171512;'));
const LEGACY_LIGHT = parseDecls(blockContaining(CSS, 'color-scheme: light;'));
const LEGACY_DARK = parseDecls(blockContaining(CSS, '[data-theme="dark"] {\n  color-scheme: dark;'));
const VANTHOR_LIGHT = parseDecls(blockContaining(CSS, '--shall-color-bg: #F4F3EF;'));
const VANTHOR_DARK = parseDecls(blockContaining(CSS, '--shall-color-bg: #141614;'));

function merged(...maps) {
  const out = new Map();
  for (const map of maps) for (const [k, v] of map) out.set(k, v);
  return out;
}
const LIGHT = merged(BRIDGE_LIGHT, LEGACY_LIGHT, VANTHOR_LIGHT);
const DARK = merged(BRIDGE_LIGHT, LEGACY_LIGHT, BRIDGE_DARK, LEGACY_DARK, VANTHOR_DARK);

// ---------------------------------------------------------------------------
// CSS colour evaluation (hex / var() / color-mix(in srgb) / transparent).
// ---------------------------------------------------------------------------
function parseHex(value) {
  const m = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
}
function splitTopLevel(value) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === '(') depth += 1;
    else if (value[i] === ')') depth -= 1;
    else if (value[i] === ',' && depth === 0) { out.push(value.slice(start, i).trim()); start = i + 1; }
  }
  out.push(value.slice(start).trim());
  return out;
}
function resolveColor(expr, tokens, depth = 0) {
  assert.ok(depth < 30, 'colour expression recursion bounded');
  const s = String(expr).trim();
  if (s.startsWith('var(')) return resolveColor(tokens.get(s.slice(4, -1).trim()), tokens, depth + 1);
  const hex = parseHex(s);
  if (hex) return hex;
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (s.startsWith('color-mix(')) {
    const inner = s.slice(s.indexOf('(') + 1, s.lastIndexOf(')'));
    const parts = splitTopLevel(inner);
    assert.match(parts[0], /^in srgb$/i, `only sRGB mixes are parsed: ${parts[0]}`);
    const arg = (part) => {
      const pct = part.match(/\s+([0-9.]+)%\s*$/);
      return { colorExpr: pct ? part.slice(0, pct.index).trim() : part, pct: pct ? Number(pct[1]) : null };
    };
    const a = arg(parts[1]);
    const b = arg(parts[2]);
    let pa = a.pct;
    let pb = b.pct;
    if (pa == null && pb == null) { pa = 50; pb = 50; }
    else if (pa == null) pa = 100 - pb;
    else if (pb == null) pb = 100 - pa;
    const ca = resolveColor(a.colorExpr, tokens, depth + 1);
    const cb = resolveColor(b.colorExpr, tokens, depth + 1);
    const wa = pa / 100;
    const wb = pb / 100;
    const alpha = ca.a * wa + cb.a * wb;
    if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
      r: (ca.r * ca.a * wa + cb.r * cb.a * wb) / alpha,
      g: (ca.g * ca.a * wa + cb.g * cb.a * wb) / alpha,
      b: (ca.b * ca.a * wa + cb.b * cb.a * wb) / alpha,
      a: alpha,
    };
  }
  throw new Error(`unsupported colour expression: ${s}`);
}
function over(top, bottom) {
  return {
    r: top.r * top.a + bottom.r * (1 - top.a),
    g: top.g * top.a + bottom.g * (1 - top.a),
    b: top.b * top.a + bottom.b * (1 - top.a),
    a: 1,
  };
}
function luminance(c) {
  const lin = (v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}
function contrast(a, b) {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
const round = (n) => Math.round(n * 100) / 100;
const rgb = (c) => `rgb(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)})`;

// The light-only ink override: the last rule that carries `color` but no
// `background` for the selector (appended at the end of the stylesheet).
function chipRules(selector) {
  const all = rulesFor(selector);
  const base = all.find((rule) => propOf(rule.body, 'background') && propOf(rule.body, 'color'));
  assert.ok(base, `base rule for ${selector} carries color + background`);
  const ink = all.filter((rule) => propOf(rule.body, 'color') && !propOf(rule.body, 'background')).at(-1);
  assert.ok(ink, `light ink override for ${selector} exists`);
  return { base, ink };
}

// ---------------------------------------------------------------------------
// 1. Approved Vanthor palette identity stays intact.
// ---------------------------------------------------------------------------
test('W761-F1: approved Vanthor palette + the generated signal/status tokens are unchanged (local chip ink only)', () => {
  assert.equal(VANTHOR_LIGHT.get('--shall-color-surface'), '#DADCE5', 'approved Vanthor light surface unchanged');
  assert.equal(VANTHOR_LIGHT.get('--shall-color-text'), '#141614', 'approved Vanthor light text unchanged');
  assert.equal(VANTHOR_DARK.get('--shall-color-surface'), '#292B32', 'approved Vanthor dark surface unchanged');
  // Signal tones come from the generated bridge and were not re-pointed.
  assert.equal(BRIDGE_LIGHT.get('--shall-color-green'), '#0b6b3a');
  assert.equal(BRIDGE_LIGHT.get('--shall-color-orange'), '#9a4a0c');
  assert.equal(BRIDGE_LIGHT.get('--shall-color-red'), '#a11d1d');
  assert.equal(BRIDGE_LIGHT.get('--shall-color-blue'), '#075985');
  assert.equal(BRIDGE_DARK.get('--shall-color-green'), '#8fdfac');
  assert.equal(BRIDGE_DARK.get('--shall-color-orange'), '#ffc091');
  assert.equal(BRIDGE_DARK.get('--shall-color-red'), '#ffb1b1');
  assert.equal(BRIDGE_DARK.get('--shall-color-blue'), '#b7e4ff');
  // The added ink is light-only: the dark/midnight/high-contrast themes keep
  // the raw signal inks (they already pass AA).
  const inkSelectors = RULES.filter((rule) => rule.body.includes('color-mix(in srgb, var(--green) 70%') || rule.body.includes('color-mix(in srgb, var(--orange) 70%')).map((rule) => rule.selector);
  assert.ok(inkSelectors.length >= 2, 'light chip ink overrides present');
  for (const selector of inkSelectors) {
    assert.ok(selector.includes(':root:not([data-theme="dark"]):not([data-theme="midnight"]):not([data-theme="high-contrast"])'), 'chip ink override is scoped to the light theme only');
  }
});

// ---------------------------------------------------------------------------
// 2. .badge.{green,red,orange,blue}: >= 4.5 in BOTH light and dark.
// ---------------------------------------------------------------------------
test('W761-F1: every .badge status chip reaches WCAG AA 4.5:1 in light and dark (tinted surface stays)', () => {
  const results = [];
  for (const tone of ['green', 'red', 'orange', 'blue']) {
    const { base, ink } = chipRules(`.badge.${tone}`);
    const bgExpr = propOf(base.body, 'background');
    const lightBg = resolveColor(bgExpr, LIGHT);
    const lightFg = resolveColor(propOf(ink.body, 'color'), LIGHT);
    const lightRatio = contrast(lightFg, lightBg);
    assert.ok(lightRatio >= 4.5, `.badge.${tone} light ${round(lightRatio)} < 4.5 (fg ${rgb(lightFg)} on ${rgb(lightBg)})`);
    assert.ok(bgExpr.includes('color-mix') && bgExpr.includes('var(--surface)'), '.badge tinted Vanthor surface composition preserved');
    const darkBg = resolveColor(bgExpr, DARK);
    const darkFg = resolveColor(propOf(base.body, 'color'), DARK);
    const darkRatio = contrast(darkFg, darkBg);
    assert.ok(darkRatio >= 4.5, `.badge.${tone} dark ${round(darkRatio)} < 4.5 (fg ${rgb(darkFg)} on ${rgb(darkBg)})`);
    results.push({ tone, light: round(lightRatio), dark: round(darkRatio) });
  }
  // Light ratios before W761-F1 were green 4.22 / orange 4.01; every value
  // must now be comfortably over the 4.5 floor.
  for (const r of results) assert.ok(r.light >= 4.5 && r.dark >= 4.5, JSON.stringify(r));
});

// ---------------------------------------------------------------------------
// 3. Help honesty chips: the documented 3.3-3.6 violations are fixed.
// ---------------------------------------------------------------------------
test('W761-F1: help honesty chips (ok tint over surface-2, warn solid surface-2) reach AA in light and dark', () => {
  const honesty = RULES.find((rule) => rule.selector.trim() === '.help-honesty');
  assert.ok(honesty, '.help-honesty rule exists');
  assert.ok(propOf(honesty.body, 'background').includes('var(--surface-2)'), 'honesty strip sits on surface-2');
  const surface2Light = resolveColor('var(--surface-2)', LIGHT);
  const surface2Dark = resolveColor('var(--surface-2)', DARK);

  const ok = chipRules('.help-honesty-chip.ok');
  const okBgExpr = propOf(ok.base.body, 'background');
  // `color-mix(... transparent)` -> an alpha tint that composites over the strip.
  const okLightBg = over(resolveColor(okBgExpr, LIGHT), surface2Light);
  const okLightFg = resolveColor(propOf(ok.ink.body, 'color'), LIGHT);
  const okLightRatio = contrast(okLightFg, okLightBg);
  assert.ok(okLightRatio >= 4.5, `help honesty ok light ${round(okLightRatio)} < 4.5`);
  const okDarkBg = over(resolveColor(okBgExpr, DARK), surface2Dark);
  const okDarkFg = resolveColor(propOf(ok.base.body, 'color'), DARK);
  const okDarkRatio = contrast(okDarkFg, okDarkBg);
  assert.ok(okDarkRatio >= 4.5, `help honesty ok dark ${round(okDarkRatio)} < 4.5`);

  const warn = chipRules('.help-honesty-chip.warn');
  const warnBgExpr = propOf(warn.base.body, 'background');
  assert.equal(warnBgExpr, 'var(--surface-2)', 'warn chip keeps the solid surface-2 background (no orange tint regression)');
  const warnLightFg = resolveColor(propOf(warn.ink.body, 'color'), LIGHT);
  const warnLightRatio = contrast(warnLightFg, surface2Light);
  assert.ok(warnLightRatio >= 4.5, `help honesty warn light ${round(warnLightRatio)} < 4.5`);
  const warnDarkFg = resolveColor(propOf(warn.base.body, 'color'), DARK);
  const warnDarkRatio = contrast(warnDarkFg, surface2Dark);
  assert.ok(warnDarkRatio >= 4.5, `help honesty warn dark ${round(warnDarkRatio)} < 4.5`);

  // The base rule the Help a11y test pins (`color: var(--orange)`) stays.
  assert.equal(propOf(warn.base.body, 'color'), 'var(--orange)');
  assert.ok(warn.ink.selector.includes(':root:not([data-theme="dark"])'), 'light-only warn ink override, not a base-rule rewrite');
});

// ---------------------------------------------------------------------------
// 4. Other signal-coloured status chips (plugin health + provider connection).
// ---------------------------------------------------------------------------
test('W761-F1: plugin health and provider-connection status chips reach AA on the light surface and surface-2', () => {
  const chars = [
    ['.ph-state--ok', '--green'], ['.ph-state--warn', '--orange'], ['.ph-state--bad', '--red'],
    ['.plugin-connection-badge--connected', '--green'], ['.plugin-connection-badge--limited', '--orange'], ['.plugin-connection-badge--reconnect', '--red'],
  ];
  for (const [selector, toneVar] of chars) {
    const ink = rulesFor(selector).filter((rule) => propOf(rule.body, 'color') && !propOf(rule.body, 'background')).at(-1);
    assert.ok(ink, `light ink override exists for ${selector}`);
    assert.ok(propOf(ink.body, 'color').includes(toneVar), `${selector} keeps its signal hue`);
    for (const [name, tokens, surfaceName] of [['light', LIGHT, '--surface'], ['light surface-2', LIGHT, '--surface-2'], ['dark', DARK, '--surface']]) {
      const fg = resolveColor(propOf(ink.body, 'color'), tokens);
      const bg = resolveColor(`var(${surfaceName})`, tokens);
      const ratio = contrast(fg, bg);
      assert.ok(ratio >= 4.5, `${selector} ${name} ${round(ratio)} < 4.5`);
    }
  }
});

// ---------------------------------------------------------------------------
// 5. The nine generated semantic status token pairs stay AA in both themes.
// ---------------------------------------------------------------------------
test('W761-F1: all nine semantic .st-* token pairs already meet AA in light and dark (no token change needed)', () => {
  const states = ['in-progress', 'done', 'blocked', 'pending', 'needs-action', 'paused', 'failed', 'cancelled', 'verifying'];
  for (const state of states) {
    const pair = (tokens) => {
      const fg = resolveColor(tokens.get(`--shall-status-${state}-foreground`), tokens);
      const bg = resolveColor(tokens.get(`--shall-status-${state}-background`), tokens);
      return contrast(fg, bg);
    };
    const lightRatio = pair(LIGHT);
    const darkRatio = pair(DARK);
    assert.ok(lightRatio >= 4.5, `st-${state} light ${round(lightRatio)} < 4.5`);
    assert.ok(darkRatio >= 4.5, `st-${state} dark ${round(darkRatio)} < 4.5`);
  }
});
