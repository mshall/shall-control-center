// VANTHOR-UI-BRAND — deterministic brand contract for the owned product UI.
//
// Covers the approved Collective symbol + Custom Futuristic wordmark geometry
// (three rounded rects + flat-top/rounded-bottom fourth, stroke wordmark,
// horizontal/vertical lockups), tagline, theme-token palette, shell metadata,
// English/Arabic copy, RTL, preserved controls and compatibility allowlist.
// No browser / network / live data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderV3Shell } from '../src/v3-shell.js';
import { renderShell } from '../src/shell.js';
import { loadBrand } from '../src/brand.js';
import { loadBranding } from '../src/branding.js';
import {
  VANTHOR_BRAND, VANTHOR_PALETTE, VANTHOR_LOGO_GEOMETRY,
  renderVanthorSymbol, renderVanthorWordmark, renderVanthorLockup, vanthorBrandCss,
  logoMotionHeadScript, logoMotionClientScript,
} from '../src/logoMotion.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '../src');
const read = (name) => readFileSync(join(SRC, name), 'utf8');
const css = read('v3-style.css');
const client = read('v3-client.js');
const v3ShellSource = read('v3-shell.js');
const legacyShellSource = read('shell.js');
const logoModuleSource = read('logoMotion.js');
const brandingSource = read('branding.js');

const PALETTE = Object.freeze({ obsidian: '#141614', warmIvory: '#F4F3EF', graphite: '#292B32', platinum: '#DADCE5' });
const SYMBOL_RECTS = Object.freeze([
  { x: '2', y: '2', width: '38', height: '38', rx: '19' },
  { x: '44', y: '2', width: '38', height: '38', rx: '19' },
  { x: '2', y: '44', width: '38', height: '38', rx: '19' },
]);
const WORDMARK_PATHS = Object.freeze([
  'M32 123 L43 145 L54 123',
  'M62 145 L73 123 L84 145',
  'M66 137 H80',
  'M94 145 V123 L113 145 V123',
  'M123 123 H145',
  'M134 123 V145',
  'M155 123 V145',
  'M174 123 V145',
  'M155 134 H174',
  'M215 145 V123 H227 Q237 123 237 130 Q237 137 227 137 H215',
  'M226 137 L237 145',
]);

function attrsOf(tag) {
  const attrs = {};
  for (const match of tag.matchAll(/([A-Za-z_:][\w:.-]*)="([^"]*)"/g)) attrs[match[1]] = match[2];
  return attrs;
}
function svgRoot(markup) {
  const match = /^(<svg\b[^>]*>)/.exec(markup);
  assert.ok(match, 'markup starts with an <svg> root');
  return { tag: match[1], attrs: attrsOf(match[1]) };
}
function rectAttrs(markup) {
  return [...markup.matchAll(/<rect\b[^>]*\/>/g)].map((match) => {
    const a = attrsOf(match[0]);
    return { x: a.x, y: a.y, width: a.width, height: a.height, rx: a.rx };
  });
}
function pathDs(markup) {
  return [...markup.matchAll(/<path\b[^>]*\bd="([^"]*)"/g)].map((match) => match[1]);
}
function allText(markup) {
  return [...markup.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]);
}
function declarationValue(block, name) {
  const line = block.split('\n').find((entry) => entry.trimStart().startsWith(`${name}:`));
  assert.ok(line, `missing ${name}`);
  return line.trim().replace(new RegExp(`^${name}:\\s*`), '').replace(/;$/, '').trim();
}
function luminance(hex) {
  const channels = [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255)
    .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}
function contrast(a, b) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}
function assertFlatVector(markup) {
  assert.doesNotMatch(markup, /<(?:linearGradient|radialGradient|filter|feDropShadow|image)\b/i, 'no gradients/shadows/bitmap images');
  assert.doesNotMatch(markup, /(?:fill|stroke)="url\(/i, 'no paint-server references');
  assert.doesNotMatch(markup, /style="[^"]*(?:gradient|shadow)/i, 'no inline gradient/shadow styles');
  assert.doesNotMatch(markup, /(?:href|xlink:href)="https?:/i, 'no remote artwork references');
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(markup), false, 'artwork uses currentColor, never fixed palette hex');
}

test('VANTHOR brand constants, approved tagline and default brand tokens', () => {
  assert.deepEqual({ ...VANTHOR_BRAND }, {
    name: 'Vanthor', nameAr: 'فانثور',
    tagline: 'Intelligence. Under Your Command.',
    logoTagline: 'INTELLIGENCE. UNDER YOUR COMMAND.',
    productLine: 'Vanthor — The Unified AI Operating Platform',
  });
  assert.deepEqual({ ...VANTHOR_PALETTE }, PALETTE);

  const dir = mkdtempSync(join(tmpdir(), 'vanthor-ui-brand-defaults-'));
  try {
    const brand = loadBrand(dir);
    assert.equal(brand.appName, 'Vanthor');
    assert.equal(brand.tagline, 'Intelligence. Under Your Command.');
    assert.equal(brand.organizationName, 'Personal', 'organization ownership label is not a product name');
    assert.equal(brand.colors.light.background, PALETTE.warmIvory);
    assert.equal(brand.colors.light.text, PALETTE.obsidian);
    assert.equal(brand.colors.light.accent, PALETTE.obsidian);
    assert.equal(brand.colors.dark.background, PALETTE.obsidian);
    assert.equal(brand.colors.dark.text, PALETTE.warmIvory);
    assert.equal(brand.colors.dark.accent, PALETTE.warmIvory);
    assert.equal(brand.colors.dark.surface, PALETTE.graphite);
    assert.equal(brand.colors.light.surface, PALETTE.platinum);
    // Legacy asset contract stays load-compatible for the existing asset loader.
    assert.equal(brand.logo.version, '53B-1');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Collective symbol — exact 84×84 geometry, currentColor, accessible and decorative forms', () => {
  const markup = renderVanthorSymbol();
  const { attrs } = svgRoot(markup);
  assert.equal(attrs.viewBox, '0 0 84 84');
  assert.equal(attrs.fill, 'currentColor');
  assert.equal(attrs.role, 'img');
  assert.equal(attrs['aria-label'], 'Vanthor');
  assert.equal(attrs.dir, 'ltr', 'brand artwork is explicitly LTR even in RTL documents');
  assert.match(markup, /^<svg\b[^>]*><title>Vanthor<\/title>/);
  assert.deepEqual(rectAttrs(markup), SYMBOL_RECTS, 'three rounded rects: (2,2) (44,2) (2,44), 38×38 rx19');
  assert.deepEqual(pathDs(markup), ['M44 44 H82 V63 A19 19 0 0 1 44 63 Z'], 'flat-top rounded-bottom fourth shape path');
  assertFlatVector(markup);
  assert.equal(markup, renderVanthorSymbol(), 'deterministic rendering');

  const decorative = renderVanthorSymbol({ decorative: true });
  assert.match(decorative, /\baria-hidden="true"/);
  assert.doesNotMatch(decorative, /role="img"|<title>/);
  assert.deepEqual(rectAttrs(decorative), SYMBOL_RECTS);

  const arabic = renderVanthorSymbol({ title: 'فانثور' });
  assert.match(arabic, /aria-label="فانثور"/);
  assert.match(arabic, /<title>فانثور<\/title>/);

  assert.deepEqual(VANTHOR_LOGO_GEOMETRY.symbol.rects.map((r) => ({ x: r.x, y: r.y })), [{ x: 2, y: 2 }, { x: 44, y: 2 }, { x: 2, y: 44 }]);
  assert.equal(VANTHOR_LOGO_GEOMETRY.symbol.path, 'M44 44 H82 V63 A19 19 0 0 1 44 63 Z');
});

test('Custom Futuristic wordmark — exact stroke paths, viewBox, round caps and no paint/gradient', () => {
  const markup = renderVanthorWordmark();
  const { attrs } = svgRoot(markup);
  assert.equal(attrs.viewBox, '28 119 214 30');
  assert.equal(attrs.fill, 'none');
  assert.equal(attrs.stroke, 'currentColor');
  assert.equal(attrs['stroke-width'], '3.5');
  assert.equal(attrs['stroke-linecap'], 'round');
  assert.equal(attrs['stroke-linejoin'], 'round');
  assert.equal(attrs.role, 'img');
  assert.equal(attrs['aria-label'], 'VANTHOR');
  assert.equal(attrs.dir, 'ltr', 'wordmark svg root declares dir=ltr');
  assert.match(markup, /^<svg\b[^>]*><title>VANTHOR<\/title>/);
  assert.deepEqual(pathDs(markup), [...WORDMARK_PATHS]);
  assert.deepEqual(rectAttrs(markup), [{ x: '185', y: '123', width: '19', height: '22', rx: '7' }], 'the O is the rounded rect');
  assertFlatVector(markup);
  assert.equal(markup, renderVanthorWordmark());
  assert.match(renderVanthorWordmark({ decorative: true }), /\baria-hidden="true"/);
  assert.equal(VANTHOR_LOGO_GEOMETRY.wordmark.strokeWidth, '3.5');
});

test('horizontal and vertical lockups place the exact approved geometry and the official logo tagline', () => {
  const horizontal = renderVanthorLockup();
  assert.equal(attrsOf(svgRoot(horizontal).tag).viewBox, '0 0 320 84');
  assert.equal(attrsOf(svgRoot(horizontal).tag).role, 'img');
  assert.equal(attrsOf(svgRoot(horizontal).tag)['aria-label'], 'Vanthor');
  assert.equal(attrsOf(svgRoot(horizontal).tag).dir, 'ltr', 'horizontal lockup svg root declares dir=ltr');
  assert.ok(horizontal.includes('<g fill="currentColor">'));
  assert.ok(horizontal.includes('<g transform="translate(76 -92)" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">'));
  assert.deepEqual(rectAttrs(horizontal).slice(0, 3), SYMBOL_RECTS);
  assert.deepEqual(rectAttrs(horizontal)[3], { x: '185', y: '123', width: '19', height: '22', rx: '7' });
  assert.deepEqual(pathDs(horizontal), ['M44 44 H82 V63 A19 19 0 0 1 44 63 Z', ...WORDMARK_PATHS]);
  assert.equal(allText(horizontal).length, 0, 'horizontal lockup has no tagline text');
  assertFlatVector(horizontal);

  const vertical = renderVanthorLockup({ layout: 'vertical' });
  assert.equal(attrsOf(svgRoot(vertical).tag).viewBox, '0 0 360 200');
  assert.equal(attrsOf(svgRoot(vertical).tag).dir, 'ltr', 'vertical lockup svg root declares dir=ltr');
  assert.ok(vertical.includes('<g transform="translate(60 0)" fill="currentColor">'));
  assert.ok(vertical.includes('<g transform="translate(45 8)" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">'));
  assert.deepEqual(rectAttrs(vertical), [
    { x: '80', y: '22', width: '38', height: '38', rx: '19' },
    { x: '122', y: '22', width: '38', height: '38', rx: '19' },
    { x: '80', y: '64', width: '38', height: '38', rx: '19' },
    { x: '185', y: '123', width: '19', height: '22', rx: '7' },
  ]);
  assert.deepEqual(pathDs(vertical), ['M122 64 H160 V83 A19 19 0 0 1 122 83 Z', ...WORDMARK_PATHS]);
  assert.deepEqual(allText(vertical), ['INTELLIGENCE. UNDER YOUR COMMAND.'], 'official uppercase logo tagline only');
  assert.match(vertical, /<text\b[^>]*font-family="system-ui, -apple-system, sans-serif"[^>]*>INTELLIGENCE\. UNDER YOUR COMMAND\.<\/text>/);
  assertFlatVector(vertical);
  assert.equal(vertical, renderVanthorLockup({ layout: 'vertical' }), 'deterministic rendering');
  assert.match(renderVanthorLockup({ layout: 'horizontal', title: 'فانثور' }), /aria-label="فانثور"/);
});

test('Vanthor palette is the generated light/dark theme tokens; status colours and focus remain accessible', async () => {
  const { DESIGN_TOKENS } = await import('../../../packages/shall-product/src/designSystemTokens.js');
  // P0-BRAND-TOKENS: the palette is no longer re-pointed by a hand-written
  // Vanthor override block. DESIGN_TOKENS.colors (single canonical definition)
  // is emitted by designTokenCss.js into the embedded generated bridge below.
  const bridgeStart = css.indexOf('/* ===== BEGIN GENERATED design-token bridge');
  const bridgeEnd = css.indexOf('/* ===== END GENERATED design-token bridge', bridgeStart);
  assert.ok(bridgeStart >= 0 && bridgeEnd > bridgeStart, 'generated DESIGN_TOKENS bridge exists in v3-style.css');
  const bridge = css.slice(bridgeStart, bridgeEnd);
  assert.ok(bridge.includes('.vanthor') === false, 'palette belongs to the shared theme layer, not a Vanthor-only theme');
  const lightStart = bridge.indexOf('\n:root {');
  assert.ok(lightStart >= 0, 'generated light token block exists');
  const lightEnd = bridge.indexOf('\n}', lightStart);
  const darkStart = bridge.indexOf('\n:root[data-theme="dark"] {');
  assert.ok(darkStart > lightStart, 'generated dark token block exists after the light block');
  const darkEnd = bridge.indexOf('\n}', darkStart);
  const light = bridge.slice(lightStart, lightEnd);
  const dark = bridge.slice(darkStart, darkEnd);

  assert.equal(declarationValue(light, '--shall-color-bg'), PALETTE.warmIvory);
  assert.equal(declarationValue(light, '--shall-color-surface'), PALETTE.platinum);
  assert.equal(declarationValue(light, '--shall-color-text'), PALETTE.obsidian);
  assert.equal(declarationValue(light, '--shall-color-muted'), PALETTE.graphite);
  assert.equal(declarationValue(light, '--shall-color-border-control'), PALETTE.graphite);
  assert.equal(declarationValue(light, '--shall-color-accent'), PALETTE.obsidian);
  assert.equal(declarationValue(light, '--shall-color-accent-hover'), PALETTE.graphite);
  assert.equal(declarationValue(light, '--shall-color-accent-ink'), PALETTE.warmIvory);
  assert.equal(declarationValue(light, '--shall-color-accent-soft'), PALETTE.platinum);
  assert.equal(declarationValue(light, '--shall-focus-color'), PALETTE.obsidian);
  assert.equal(declarationValue(light, '--shall-focus-ring'), `2px solid ${PALETTE.obsidian}`);

  assert.equal(declarationValue(dark, '--shall-color-bg'), PALETTE.obsidian);
  assert.equal(declarationValue(dark, '--shall-color-surface'), PALETTE.graphite);
  assert.equal(declarationValue(dark, '--shall-color-text'), PALETTE.warmIvory);
  assert.equal(declarationValue(dark, '--shall-color-muted'), PALETTE.platinum);
  assert.equal(declarationValue(dark, '--shall-color-border-control'), PALETTE.platinum);
  assert.equal(declarationValue(dark, '--shall-color-accent'), PALETTE.warmIvory);
  assert.equal(declarationValue(dark, '--shall-color-accent-hover'), PALETTE.platinum);
  assert.equal(declarationValue(dark, '--shall-color-accent-ink'), PALETTE.obsidian);
  assert.equal(declarationValue(dark, '--shall-color-accent-soft'), PALETTE.graphite);
  assert.equal(declarationValue(dark, '--shall-focus-color'), PALETTE.warmIvory);
  assert.equal(declarationValue(dark, '--shall-focus-ring'), `2px solid ${PALETTE.warmIvory}`);

  // All 18 generated colour roles equal the canonical palette, in both themes.
  const kebab = (role) => role.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([a-zA-Z])(\d)/g, '$1-$2').toLowerCase();
  for (const theme of ['light', 'dark']) {
    const block = theme === 'light' ? light : dark;
    for (const [role, value] of Object.entries(DESIGN_TOKENS.colors[theme])) {
      assert.equal(declarationValue(block, `--shall-color-${kebab(role)}`), value, `${theme} generated ${role}`);
    }
    // Status feedback tokens are generated from STATUS_COLORS and are never
    // recoloured with the four brand inks (independent functional semantics).
    assert.doesNotMatch(block, /--shall-status-[a-z-]+\s*:\s*#(?:141614|F4F3EF|292B32|DADCE5)\b/i, 'semantic status tokens are not recoloured with brand inks');
  }

  // Single-source proof: after the generated bridge there is no second
  // hand-written copy of the palette (the Vanthor override block was removed).
  const afterBridge = css.slice(bridgeEnd);
  assert.equal(/--shall-color-[a-z0-9-]+\s*:\s*#/i.test(afterBridge), false, 'no palette literal override after the generated bridge');
  assert.equal((css.match(/--shall-color-bg\s*:/g) || []).length, 2, 'exactly two --shall-color-bg definitions: generated light + generated dark');
  assert.ok(css.includes('--shall-status-done-foreground: #166534;'), 'frozen semantic status light token remains in the generated bridge');
  assert.ok(css.includes('--shall-status-done-foreground: #b8f4cd;'), 'frozen semantic status dark token remains');
  assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'), 'reduced-motion policy survives the palette change');

  // WCAG contrast — text pairs >= 4.5:1, focus ring (non-text) >= 3:1.
  for (const [label, fg, bg, minimum] of [
    ['light text/bg', PALETTE.obsidian, PALETTE.warmIvory, 4.5],
    ['light text/surface', PALETTE.obsidian, PALETTE.platinum, 4.5],
    ['light muted/bg', PALETTE.graphite, PALETTE.warmIvory, 4.5],
    ['light accent ink/accent', PALETTE.warmIvory, PALETTE.obsidian, 4.5],
    ['light focus/bg', PALETTE.obsidian, PALETTE.warmIvory, 3],
    ['dark text/bg', PALETTE.warmIvory, PALETTE.obsidian, 4.5],
    ['dark text/surface', PALETTE.warmIvory, PALETTE.graphite, 4.5],
    ['dark muted/bg', PALETTE.platinum, PALETTE.obsidian, 4.5],
    ['dark accent ink/accent', PALETTE.obsidian, PALETTE.warmIvory, 4.5],
    ['dark focus/bg', PALETTE.warmIvory, PALETTE.obsidian, 3],
  ]) assert.ok(contrast(fg, bg) >= minimum, `${label} contrast ${contrast(fg, bg).toFixed(2)}:1`);
});

test('v3 shell: canonical Vanthor metadata, theme-aware colour, RTL and the approved lockup — no old mascot markup', () => {
  const html = renderV3Shell();
  assert.match(html, /<html lang="en" data-theme="light">/);
  assert.match(html, /<title>Vanthor<\/title>/);
  assert.match(html, /<meta name="description" content="Vanthor — The Unified AI Operating Platform" \/>/);
  assert.match(html, /<meta property="og:type" content="website" \/>/);
  assert.match(html, /<meta property="og:site_name" content="Vanthor" \/>/);
  assert.match(html, /<meta property="og:title" content="Vanthor" \/>/);
  assert.match(html, /<meta property="og:description" content="Vanthor — The Unified AI Operating Platform" \/>/);
  assert.match(html, /<meta property="og:image" content="\/assets\/vanthor\/social\/og-1200x630\.png" \/>/);
  assert.match(html, /<meta name="twitter:card" content="summary_large_image" \/>/);
  assert.match(html, /<meta name="twitter:title" content="Vanthor" \/>/);
  assert.match(html, /<meta name="twitter:image" content="\/assets\/vanthor\/social\/og-1200x630\.png" \/>/);
  assert.match(html, /<meta name="theme-color" media="\(prefers-color-scheme: light\)" content="#F4F3EF" \/>/);
  assert.match(html, /<meta name="theme-color" media="\(prefers-color-scheme: dark\)" content="#141614" \/>/);
  assert.match(html, /<link rel="icon" href="\/assets\/vanthor\/favicon\/favicon\.ico" sizes="any" \/>/);
  assert.match(html, /<link rel="icon" type="image\/png" sizes="32x32" href="\/assets\/vanthor\/favicon\/favicon-32\.png" \/>/);
  assert.match(html, /<link rel="apple-touch-icon" sizes="180x180" href="\/assets\/vanthor\/app-icons\/pwa\/apple-touch-icon-180\.png" \/>/);

  assert.equal((html.match(/data-vanthor-logo="horizontal"/g) || []).length, 1, 'sidebar brand lockup');
  assert.equal((html.match(/data-vanthor-logo="symbol"/g) || []).length, 2, 'collapsed rail + mobile symbol-only slots');
  assert.ok(html.includes('viewBox="0 0 320 84"'));
  assert.ok(html.includes('viewBox="0 0 84 84"'));
  assert.ok(html.includes('aria-label="Vanthor"'));
  assert.equal(/Shall/.test(html), false, 'no legacy visible brand word in the rendered main shell');
  const markupOnly = html.replace(/<script[\s\S]*?<\/script>/g, '');
  assert.equal(markupOnly.includes('data-shall-logo-motion'), false, 'old mascot artwork is not rendered (the retained preference script still queries the legacy hook)');
  assert.equal(markupOnly.includes('data-shall-logo-static-fallback'), false);
  assert.equal(html.includes('/assets/brand/'), false, 'main shell references only canonical Vanthor asset paths');
  assert.equal(html.includes('shall-53B'), false);
  const bodyOnly = html.slice(html.indexOf('<body>'));
  assert.equal(bodyOnly.includes('vanthor-tagline'), false, 'brand tagline is placed in content surfaces, not stacked in the sidebar');

  // Brand CSS is scoped and flat; colours come from currentColor, never fixed hex.
  const brandCss = vanthorBrandCss();
  assert.match(brandCss, /\.vanthor-logo \{[^}]*direction:\s*ltr;/, 'brand CSS pins computed direction to ltr inside RTL documents');
  assert.ok(html.includes(brandCss));
  assert.doesNotMatch(brandCss, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(brandCss, /(?:linear|radial)-gradient\(|box-shadow\s*:|filter\s*:|drop-shadow\(/i);
  assert.match(brandCss, /\.vanthor-logo \{[^}]*color:\s*currentColor/);
  assert.match(brandCss, /prefers-reduced-motion: reduce/);
  assert.ok(brandCss.includes('.brand-compact .vanthor-logo--symbol { height: 28px; width: 28px; }'));

  // Mobile + RTL + accessibility shell contracts survive the rebrand.
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content" \/>/);
  assert.match(html, /<a class="skip-link" href="#v3-view" data-i18n="skipToContent">Skip to content<\/a>/);
  assert.match(html, /<aside id="v3-sidebar" class="sidebar" aria-label="Workspace navigation">/);
  const ar = renderV3Shell({ locale: 'ar', theme: 'dark' });
  assert.match(ar, /<html lang="ar" data-theme="dark" dir="rtl">/);
  assert.match(ar, /aria-label="فانثور"/);
  assert.match(ar, /<title>Vanthor<\/title>/);
  assert.match(ar, /<meta name="theme-color" media="\(prefers-color-scheme: dark\)" content="#141614" \/>/);

  // Same five mobile bottom-nav destinations — no new top-level tab.
  const bottom = /<nav id="v3-bottom"[^>]*>([\s\S]*?)<\/nav>/.exec(html);
  assert.ok(bottom);
  assert.deepEqual([...bottom[1].matchAll(/data-view="([^"]+)"/g)].map((match) => match[1]), ['chat', 'backlog', 'progress', 'actions', 'more']);
  for (const marker of ['⌘B', '⌘K', '⌘N', 'id="v3-mode-select"', 'id="v3-permission"', 'id="v3-quick-theme"', 'id="v3-quick-locale"', 'id="v3-schedule-row"', 'data-i18n-placeholder="composerPlaceholder"']) {
    assert.ok(html.includes(marker), `preserved control contract: ${marker}`);
  }
  assert.ok(html.includes(logoMotionHeadScript()));
  assert.ok(html.includes(logoMotionClientScript()));
  assert.match(renderV3Shell({ brand: { appName: 'Example' } }), /<title>Example — Workspace<\/title>/, 'custom runtime brand override keeps its title suffix');

  assert.equal(v3ShellSource.includes('shall-53B'), false);
  assert.equal(v3ShellSource.includes('renderShallLogo'), false);
  assert.ok(v3ShellSource.includes('renderVanthorLockup(') && v3ShellSource.includes('renderVanthorSymbol(') && v3ShellSource.includes('vanthorBrandCss()'));
});

test('v3 client copy: Vanthor names across surfaces, Arabic localization, and only documented legacy identifiers/comments left', () => {
  // User-facing copy that must be present after the rebrand.
  for (const expected of [
    'Vanthor Design Studio', 'Diagnose Vanthor', 'Vanthor is locked', 'Lock Vanthor',
    'Vanthor could not start', 'Vanthor Development', 'Install Vanthor',
    'Vanthor never substitutes another workspace or project.',
    'Vanthor chooses the right agent', 'Vanthor keeps each person',
    'Vanthor shows no previous account', 'Vanthor records a game project',
    'Vanthor will only report what is actually installed',
    'Vanthor does not request or use this permission', 'Vanthor never requests your Google password.',
    'Vanthor installed as an app.', 'Vanthor is available in English and Arabic',
    'Open with Vanthor', 'Ask Vanthor',
    'راسل فانثور', 'تثبيت فانثور', 'تشخيص فانثور', 'يتوفر فانثور', 'وسّع فانثور',
  ]) assert.ok(client.includes(expected), `missing Vanthor copy: ${expected}`);

  // Old visible brand copy must be gone (not a blind global replace of IDs).
  for (const legacy of [
    'Shall Development', 'Shall Design Studio', 'Shall Warm Neutral', 'Diagnose Shall',
    'Shall is locked', 'Lock Shall', 'Shall could not start', 'Install Shall',
    'Shall never substitutes', 'Shall chooses', 'Shall keeps', 'Shall shows',
    'Shall installed', 'Shall is available', 'Shall tells you', 'Shall says so',
    'Shall does not request', 'Shall never requests', 'Open with Shall', 'Ask Shall',
    'Short-lived Shall pairing page', 'Shall never requests your Google password.',
  ]) assert.equal(client.includes(legacy), false, `legacy visible copy remains: ${legacy}`);

  // The only literal "Shall Control Center" left is the test-harness source
  // slicing marker comment (54 vm harnesses depend on this exact line).
  const marker = '// Shall Control Center V3.0 browser shell.';
  assert.equal(client.split(marker).length - 1, 1);
  assert.equal(client.split('Shall Control Center').length - 1, 1);
  const standalone = /(?<![A-Za-z0-9_$-])Shall(?![A-Za-z0-9_-])/;
  for (const [index, line] of client.split('\n').entries()) {
    if (line.trim() === marker) continue;
    assert.equal(standalone.test(line), false, `unexpected standalone Shall in v3-client line ${index + 1}: ${line.slice(0, 120)}`);
  }
  // Internal identifiers deliberately retained (camelCase only — never display copy).
  for (const compat of ['async function diagnoseShall()', 'async function lockShall(', 'diagnoseShall()', "lockShall('inactivity')"]) {
    assert.ok(client.includes(compat), `internal compatibility identifier missing: ${compat}`);
  }
  // Harness stub compatibility: the helpers keep vm-based UI tests renderable
  // while the browser always uses the imported inline Vanthor renderers.
  assert.ok(client.includes('renderVanthorLockup, renderVanthorSymbol, VANTHOR_BRAND'));
  assert.ok(client.includes('function vanthorSymbolSvg(') && client.includes('function vanthorLockupSvg('));
  assert.ok(client.includes("import { renderShallLogo }") === false, 'legacy logo asset module is no longer imported');
  assert.equal(client.includes('shall-53B'), false, 'no old brand asset dependency in the browser client');
  assert.equal(client.includes("'/brand/shall-53B/shall-logo.js'"), false);

  // Brand placement: welcome + settings + three auth marks with tagline copy.
  assert.ok(client.includes('<p class="vanthor-tagline">${vanthorBrandTagline()}</p>'));
  assert.ok(client.includes('vanthorLockupSvg({ layout: \'horizontal\', className: \'settings-brand\' })'));
  assert.ok((client.match(/vanthorSymbolSvg\(\{ decorative: true, className: '(?:welcome-symbol|auth-symbol)' \}\)/g) || []).length === 4);
  assert.ok((client.match(/<div class="vanthor-tagline">\$\{vanthorBrandTagline\(\)\}<\/div>/g) || []).length === 4);
  assert.equal(client.includes('${renderShallLogo('), false, 'visible render calls use the Vanthor renderers');

  // Arabic placeholder remains wired through the same i18n keys / RTL hook.
  assert.ok(client.includes("composerPlaceholder: 'راسل فانثور…  / للأوامر، ⇧↵ لسطر جديد'"));
  assert.ok(client.includes('data-locale-set="ar"'));
  assert.ok(client.includes('data-locale-set="en"'));

  // Stable storage keys / schema ids / routes / env identifiers are untouched.
  for (const stable of [
    "'shall.v3.theme'", "'shall.v3.locale'", "'shall.v3.workspaceId'", "'shall.v3.draft.'",
    "'shall.v3.conversation.'", "'shall.v3.permission'", "'shall.v3.mode'",
    "'shall.powerRecovery.readiness.v1'", "'shall.missionControl.v1'",
    "'open_with_shall'", "'ask_shall'", 'SHALL_PLUGIN_CONNECTION_FLOWS',
    'SHALL_PROACTIVE_WEBHOOK_ORIGINS', '/api/v1/auth/status', 'data-theme-set="midnight"',
    'data-theme-set="high-contrast"',
  ]) assert.ok(client.includes(stable), `stable internal identifier/route changed: ${stable}`);

  // Shortcuts, dialogs and primary view contracts remain intact in source.
  for (const preserved of ['Mac', 'Escape', 'function openModal(', 'function toast(', 'initTheme(); initFontScale();']) {
    assert.ok(client.includes(preserved), `preserved client contract missing: ${preserved}`);
  }
});

test('legacy shell uses Vanthor lockup, approved light/dark tokens and keeps its tab set/controls', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vanthor-ui-brand-legacy-'));
  try {
    const brand = loadBrand(dir);
    const html = renderShell({ brand });
    assert.match(html, /<title>Vanthor<\/title>/);
    assert.equal(/Shall/.test(html), false, 'no legacy visible brand word in the legacy shell');
    assert.ok(html.includes('data-vanthor-logo="horizontal"'));
    assert.ok(html.includes('viewBox="0 0 320 84"'));
    assert.ok(html.includes('Intelligence. Under Your Command.'), 'brand-placement tagline');
    assert.equal(html.includes('/assets/brand/logo'), false);
    assert.equal(html.includes('shall-53B'), false);

    assert.ok(html.includes('--bg:#F4F3EF'));
    assert.ok(html.includes('--text:#141614'));
    assert.ok(html.includes('--bg:#141614'));
    assert.ok(html.includes('--text:#F4F3EF'));
    assert.ok(html.includes('--surface:#DADCE5'));
    assert.ok(html.includes('--surface:#292B32'));
    assert.ok(html.includes(':focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }'));
    assert.ok(html.includes('@media (max-width: 860px)'));

    // Existing legacy navigation tabs stay unchanged (no added/removed top-level tabs).
    const tabs = [...html.matchAll(/<button data-tab="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(tabs, ['overview', 'structure', 'cockpit', 'compose', 'kanban', 'models', 'workforce', 'fleet', 'integrations', 'outcomes', 'cost']);
    for (const marker of ['id="theme"', '<option value="light">', '<option value="dark">', '<option value="navy">', '<option value="sand">', '<option value="forest">']) {
      assert.ok(html.includes(marker), `legacy theme control preserved: ${marker}`);
    }
    assert.ok(html.includes('id="new-project-btn"') && html.includes('id="project-list"'));
    assert.equal(legacyShellSource.includes('renderShallLogo'), false);
    assert.equal(legacyShellSource.includes('shall-53B'), false);
    assert.ok(legacyShellSource.includes('renderVanthorLockup('));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('compatibility allowlist is explicit: legacy asset loader routes stay, legacy mascot engine stays pure, no visual leak into Vanthor', () => {
  // branding.js was deliberately left as the legacy 53B asset loader: app.js
  // gameIconRoutes requires these three keys and old installed clients use the
  // compatibility routes. Vanthor UI no longer references these assets.
  const branding = loadBranding();
  for (const key of ['/icon.svg', '/assets/brand/icon-192.png', '/assets/brand/icon-512.png', '/assets/brand/logo-light.svg']) {
    assert.ok(branding.assets.has(key), `compatibility asset key missing: ${key}`);
    assert.ok(branding.assets.get(key).bytes.length > 0);
  }
  assert.ok(brandingSource.includes("assetVersion !== '53B-1'"));
  assert.ok(brandingSource.includes('brand/shall-53B') || brandingSource.includes("'brand', 'shall-53B'"));
  assert.equal(brandingSource.includes('Shall Control Center'), false);

  // logoMotion.js keeps the tested legacy mascot engine exports (existing tests
  // and saved preferences keep working) but the Vanthor shell never renders it.
  assert.equal(logoModuleSource.includes("export function renderShallLogo"), false);
  assert.ok(logoModuleSource.includes('export function logoMotionClientScript()'));
  assert.ok(logoModuleSource.includes('export const VANTHOR_LOGO_GEOMETRY'));
  assert.ok(logoModuleSource.includes('renderVanthorLockup'));
  assert.ok(logoMotionHeadScript().includes('shall.v3.logoMotion'), 'logo-motion preference storage key unchanged');

  // The only legacy mascot artwork files live inside the legacy module helpers,
  // never in the Vanthor shell/client or the visible v3 stylesheet.
  assert.ok(logoModuleSource.includes("light: 'shall-53B-logo-light.svg'"), 'legacy pure engine keeps its master-file mapping for existing tests');
  assert.equal(v3ShellSource.includes('logoMotionCss('), false);
  assert.equal(v3ShellSource.includes('logoMotionVariantCss('), false);
  assert.equal(css.includes('.shall-logo'), false);
  assert.equal(client.includes("'/brand/shall-53B/shall-logo.js'"), false);
});
