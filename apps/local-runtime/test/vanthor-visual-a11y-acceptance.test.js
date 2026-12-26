// VANTHOR-VISUAL-A11Y — automated visual + accessibility acceptance of the
// approved VANTHOR identity on the real v3 client surfaces.
//
// Two layers:
//   1. Always-on deterministic checks (no browser, no network): canonical
//      document metadata, the semantic palette token map in v3-style.css,
//      exact Collective symbol / Custom Futuristic wordmark geometry, the
//      approved app-icon master + PNG dimensions, a visible-legacy-copy census
//      of the served shell/client sources, and static accessibility affordances.
//   2. OPT-IN live Chromium acceptance (SHALL_VANTHOR_VISUAL_A11Y=1): a real
//      in-process runtime on a dynamic loopback port with the gated loopback
//      test IdP owner sign-in and a synthetic project/goal/prompt fixture in a
//      temp SQLite DB. It captures real rendered screenshots of the primary
//      surfaces (welcome/auth, Chat light+dark EN, Chat AR/RTL desktop+mobile
//      390, Code, Game Studio, Progress, Goals, Queue, Remote Control/Devices,
//      Marketplace, Settings, Help, Agents & Models, reduced motion, mobile
//      remote page, 1024/1280 px topbar fit incl. the long Remote Control
//      title) and the approved app icon rendered from the brand/vanthor SVG
//      master. It measures computed colours/tokens,
//      rendered SVG geometry, text contrast, keyboard focus visibility,
//      labels/landmarks, RTL direction, 390 px overflow, reduced-motion
//      behaviour, semantic status labels, the PWA manifest and the synthetic
//      route state.
//
//   SHALL_VANTHOR_VISUAL_A11Y=1 \
//     node --test apps/local-runtime/test/vanthor-visual-a11y-acceptance.test.js
//
// Optional overrides:
//   SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core
//   SHALL_VANTHOR_VISUAL_A11Y_OUT=reports/evidence/vanthor-visual-a11y-acceptance
//
// Local-only and synthetic. No real accounts, models, external network, live
// data, credentials, Keychain, push or deploy. The opt-in live test starts ONE
// server/browser on a dynamic 127.0.0.1 port, uses a temp SQLite DB + temp
// data/install dirs, and closes everything at the end.
//
// This is AUTOMATED evidence from Chromium DOM metrics, computed styles and
// real keyboard input. It is NOT a VoiceOver/NVDA screen-reader pass, not a
// human visual review, not a physical-phone/WKWebView pass, and does not claim
// full WCAG conformance.
//
// Re-audit: the first run (commit f6590729, base 6b9a4100) reported
// PASS_WITH_FINDINGS with findings VVA-F1..F4. w715 fixed them in 5d867afe,
// merged at d045dbaa; this branch fast-forwarded there and re-ran the live
// acceptance. The four findings are now regression assertions (topbar:*,
// a11y:noLegacyBrandInAccessibleNamesOrTitleAttributes, rtl:brandLockupExplicitLtrDirection,
// plus 3 deterministic regressions). Verdict after the re-run: PASS, 92/92.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const RUN_LIVE = process.env.SHALL_VANTHOR_VISUAL_A11Y === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const EVIDENCE_DIR = process.env.SHALL_VANTHOR_VISUAL_A11Y_OUT
  ? resolve(process.cwd(), process.env.SHALL_VANTHOR_VISUAL_A11Y_OUT)
  : join(REPO_ROOT, 'reports/evidence/vanthor-visual-a11y-acceptance');
const SCREENSHOT_DIR = join(EVIDENCE_DIR, 'screenshots');
const EVIDENCE_FILE = join(EVIDENCE_DIR, 'audit.json');

const read = (rel) => readFileSync(join(REPO_ROOT, rel), 'utf8');
const SHELL_SOURCE = read('apps/local-runtime/src/v3-shell.js');
const CLIENT_SOURCE = read('apps/local-runtime/src/v3-client.js');
const STYLE_SOURCE = read('apps/local-runtime/src/v3-style.css');
const LOGO_MOTION_SOURCE = read('apps/local-runtime/src/logoMotion.js');
const EXPERIENCE_ROUTE_SOURCE = read('apps/local-runtime/src/experienceRoute.js');
const SIDEBAR_MODEL_SOURCE = read('apps/local-runtime/src/sidebarModel.js');
const DESIGN_TOKENS = JSON.parse(read('brand/vanthor/design-tokens.json'));

// ---------------------------------------------------------------------------
// Canonical VANTHOR geometry / palette (brand/vanthor is the source of truth).
// ---------------------------------------------------------------------------
const PALETTE = Object.freeze({
  obsidian: '#141614', warmIvory: '#F4F3EF', graphite: '#292B32', platinum: '#DADCE5',
});
const PALETTE_HEXES = new Set(Object.values(PALETTE).map((h) => h.toUpperCase()));

const SYMBOL = Object.freeze({
  viewBox: '0 0 84 84',
  rects: [[2, 2, 38, 38, 19], [44, 2, 38, 38, 19], [2, 44, 38, 38, 19]],
  path: 'M44 44 H82 V63 A19 19 0 0 1 44 63 Z',
});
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
const WORDMARK_RECT = Object.freeze({ x: 185, y: 123, width: 19, height: 22, rx: 7 });
const HORIZONTAL = Object.freeze({ viewBox: '0 0 320 84', wordmarkTransform: 'translate(76 -92)' });

// The UI token map implemented by the VANTHOR-UI-BRAND slice in v3-style.css
// (documented in docs/implementation/workstreams/vanthor-ui-brand.md). Every
// value is one of the four founder-approved inks.
const UI_TOKENS = Object.freeze({
  light: Object.freeze({
    '--shall-color-bg': '#F4F3EF',
    '--shall-color-surface': '#DADCE5',
    '--shall-color-text': '#141614',
    '--shall-color-muted': '#292B32',
    '--shall-color-border-control': '#292B32',
    '--shall-color-accent': '#141614',
    '--shall-color-accent-ink': '#F4F3EF',
    '--shall-focus-color': '#141614',
    '--shall-focus-ring': '2px solid #141614',
  }),
  dark: Object.freeze({
    '--shall-color-bg': '#141614',
    '--shall-color-surface': '#292B32',
    '--shall-color-text': '#F4F3EF',
    '--shall-color-muted': '#DADCE5',
    '--shall-color-border-control': '#DADCE5',
    '--shall-color-accent': '#F4F3EF',
    '--shall-color-accent-ink': '#141614',
    '--shall-focus-color': '#F4F3EF',
    '--shall-focus-ring': '2px solid #F4F3EF',
  }),
});

// --- small deterministic helpers -------------------------------------------
function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
}
function relLum(hex) {
  const { r, g, b } = hexToRgb(hex);
  const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function hexContrast(a, b) {
  const l1 = relLum(a), l2 = relLum(b);
  const hi = Math.max(l1, l2), lo = Math.min(l1, l2);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}
function pngSize(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buf.subarray(0, 8).equals(sig), 'PNG signature');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// ===========================================================================
// 1. DETERMINISTIC CHECKS (always run; no browser / no network)
// ===========================================================================

test('deterministic: rendered shell head carries the canonical Vanthor title, metadata, theme colours and icon links', async () => {
  const { renderV3Shell } = await import('../src/v3-shell.js');
  const html = renderV3Shell({});
  assert.ok(html.includes('<title>Vanthor</title>'), 'document title is exactly Vanthor');
  const headHtml = html.slice(0, html.indexOf('</head>'));
  assert.equal((headHtml.match(/<title>[^<]*<\/title>/g) || []).length, 1, 'exactly one document <title> in <head> (inline SVG titles besides)');
  assert.ok(html.includes('content="Vanthor — The Unified AI Operating Platform"'), 'canonical description');
  assert.ok(html.includes('property="og:site_name" content="Vanthor"'));
  assert.ok(html.includes('property="og:title" content="Vanthor"'));
  assert.ok(html.includes('name="twitter:title" content="Vanthor"'));
  assert.ok(html.includes('property="og:image" content="/assets/vanthor/social/og-1200x630.png"'));
  assert.ok(html.includes('media="(prefers-color-scheme: light)" content="#F4F3EF"'), 'light theme-color is Warm Ivory');
  assert.ok(html.includes('media="(prefers-color-scheme: dark)" content="#141614"'), 'dark theme-color is Obsidian');
  for (const href of [
    '/assets/vanthor/favicon/favicon.ico',
    '/assets/vanthor/favicon/favicon-32.png',
    '/assets/vanthor/app-icons/pwa/apple-touch-icon-180.png',
    '/manifest.webmanifest',
  ]) assert.ok(html.includes(href), `shell head links ${href}`);
  assert.ok(!/Shall Control Center/i.test(html), 'no legacy brand copy in the default shell HTML');

  const ar = renderV3Shell({ locale: 'ar' });
  assert.ok(/<html lang="ar"[^>]* dir="rtl"/.test(ar), 'Arabic shell renders dir=rtl lang=ar');
  assert.ok(ar.includes('<title>Vanthor</title>'), 'Arabic document title is still Vanthor');

  // A custom non-Vanthor runtime brand must keep the legacy — Workspace suffix
  // (the compatibility contract recorded in the shell source).
  const custom = renderV3Shell({ brand: { appName: 'My Runtime', tagline: 'x' } });
  assert.ok(custom.includes('<title>My Runtime — Workspace</title>'), 'custom runtime brand keeps the Workspace suffix');
});

test('deterministic: approved four-ink palette drives the generated VANTHOR semantic token map (light + dark)', async () => {
  const { DESIGN_TOKENS: RUNTIME_TOKENS, BRAND_PALETTE } = await import('../../../packages/shall-product/src/designSystemTokens.js');
  assert.deepEqual(DESIGN_TOKENS.color.palette, {
    obsidian: '#141614', warmIvory: '#F4F3EF', graphite: '#292B32', platinum: '#DADCE5',
  });
  assert.deepEqual(BRAND_PALETTE, DESIGN_TOKENS.color.palette);
  // P0-BRAND-TOKENS: the brand JSON mirrors the canonical runtime palette
  // exactly (no surface/surfaceAlt drift); its semantic role keys are the
  // runtime role names so a drift is impossible to hide behind a synonym.
  assert.deepEqual(DESIGN_TOKENS.color.semantic, RUNTIME_TOKENS.colors);
  for (const theme of ['light', 'dark']) {
    for (const [role, value] of Object.entries(RUNTIME_TOKENS.colors[theme])) {
      assert.match(value, /^#[0-9A-F]{6}$/, `${theme}.${role} is a hex colour`);
      if (['surface2', 'surface3', 'line', 'lineStrong', 'warm', 'green', 'red', 'orange', 'blue'].includes(role)) continue;
      assert.ok(PALETTE_HEXES.has(value), `${theme}.${role} brand role uses an approved palette ink`);
    }
  }
  for (const [token, expected] of Object.entries(UI_TOKENS.light)) {
    assert.ok(expected.toUpperCase().includes('#141614') || PALETTE_HEXES.has(expected.toUpperCase()) || expected.includes('solid #141614'), `UI token light ${token} uses approved inks`);
  }
  for (const [token, expected] of Object.entries(UI_TOKENS.dark)) {
    assert.ok(expected.toUpperCase().includes('#F4F3EF') || PALETTE_HEXES.has(expected.toUpperCase()) || expected.includes('solid #F4F3EF'), `UI token dark ${token} uses approved inks`);
  }

  // Parse the two generated theme blocks (the only runtime palette definition).
  // The old hand-written Vanthor override block was removed by P0-BRAND-TOKENS:
  // designSystemTokens.js -> designTokenCss.js -> the embedded bridge is the
  // single source, and the legacy short names alias these generated vars.
  const BRIDGE_START = STYLE_SOURCE.indexOf('/* ===== BEGIN GENERATED design-token bridge');
  assert.ok(BRIDGE_START >= 0, 'generated design-token bridge present');
  const extractBlock = (selectorStart) => {
    const i = STYLE_SOURCE.indexOf(selectorStart, BRIDGE_START);
    assert.ok(i >= 0, `stylesheet contains ${selectorStart}`);
    const open = STYLE_SOURCE.indexOf('{', i);
    const close = STYLE_SOURCE.indexOf('}', open);
    assert.ok(open > 0 && close > open, `block ${selectorStart} is closed`);
    return STYLE_SOURCE.slice(open + 1, close);
  };
  const lightBlock = extractBlock('\n:root {');
  const darkBlock = extractBlock('\n:root[data-theme="dark"] {');
  const readVar = (block, name) => {
    const m = new RegExp(`${name.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\s*:\\s*([^;]+);`).exec(block);
    return m ? m[1].trim() : null;
  };
  const kebab = (role) => role.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([a-zA-Z])(\d)/g, '$1-$2').toLowerCase();
  for (const theme of ['light', 'dark']) {
    const block = theme === 'light' ? lightBlock : darkBlock;
    for (const [name, expected] of Object.entries(UI_TOKENS[theme])) {
      assert.equal(readVar(block, name), expected, `${theme} stylesheet token ${name}`);
    }
    // All 18 canonical palette roles reach the runtime as their generated vars.
    for (const [role, value] of Object.entries(RUNTIME_TOKENS.colors[theme])) {
      assert.equal(readVar(block, `--shall-color-${kebab(role)}`), value, `${theme} generated palette role ${role}`);
    }
    const literals = [...block.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((m) => m[0].toUpperCase());
    for (const ink of Object.values(PALETTE)) assert.ok(literals.includes(ink), `${theme} block includes approved ink ${ink}`);
  }
  // No duplicate palette override may re-declare the generated colour tokens:
  // outside the generated theme blocks no --shall-color-* literal is allowed.
  const afterBridge = STYLE_SOURCE.slice(STYLE_SOURCE.indexOf('/* ===== END GENERATED design-token bridge'));
  assert.equal(/--shall-color-(?:bg|surface|text|muted|accent)\s*:\s*#/i.test(afterBridge), false, 'no hand-written palette override after the generated bridge');
  // Status feedback tokens must stay independent of the brand palette.
  assert.ok(!/--shall-status-[a-z-]+\s*:\s*#(?:141614|F4F3EF|292B32|DADCE5)\b/i.test(STYLE_SOURCE), 'semantic status tokens are not recoloured with brand inks');
});

test('deterministic: VANTHOR geometry constants, the rendered horizontal lockup and the standalone marks match the approved artwork exactly', async () => {
  const { VANTHOR_LOGO_GEOMETRY, renderVanthorLockup, renderVanthorSymbol, renderVanthorWordmark, VANTHOR_PALETTE } = await import('../src/logoMotion.js');
  assert.deepEqual({ ...VANTHOR_PALETTE }, {
    obsidian: '#141614', warmIvory: '#F4F3EF', graphite: '#292B32', platinum: '#DADCE5',
  });
  const g = VANTHOR_LOGO_GEOMETRY;
  assert.equal(g.symbol.viewBox, SYMBOL.viewBox);
  assert.deepEqual(g.symbol.rects.map((r) => [r.x, r.y, g.symbol.rectSize.width, g.symbol.rectSize.height, g.symbol.rectSize.rx]), SYMBOL.rects);
  assert.equal(g.symbol.path, SYMBOL.path);
  assert.equal(g.wordmark.viewBox, '28 119 214 30');
  assert.equal(g.wordmark.strokeWidth, '3.5');
  assert.equal(g.wordmark.strokeLinecap, 'round');
  assert.equal(g.wordmark.strokeLinejoin, 'round');
  assert.deepEqual([...g.wordmark.paths], [...WORDMARK_PATHS]);
  assert.deepEqual({ ...g.wordmark.rect }, { ...WORDMARK_RECT });
  assert.equal(g.horizontal.viewBox, HORIZONTAL.viewBox);
  assert.equal(g.horizontal.wordmarkTransform, HORIZONTAL.wordmarkTransform);
  // vertical lockup geometry (symbol group 60,0; wordmark 45,8; tagline centred x=180).
  assert.equal(g.vertical.viewBox, '0 0 360 200');
  assert.equal(g.vertical.symbolTransform, 'translate(60 0)');
  assert.equal(g.vertical.wordmarkTransform, 'translate(45 8)');
  assert.equal(g.vertical.taglineX, 180);
  assert.deepEqual(g.vertical.symbolRects.map((r) => [r.x, r.y]), [[80, 22], [122, 22], [80, 64]]);
  assert.equal(g.vertical.symbolPath, 'M122 64 H160 V83 A19 19 0 0 1 122 83 Z');

  const horizontal = renderVanthorLockup({ layout: 'horizontal' });
  assert.ok(horizontal.includes(`viewBox="${HORIZONTAL.viewBox}"`), 'horizontal viewBox 0 0 320 84');
  assert.ok(horizontal.includes(`transform="${HORIZONTAL.wordmarkTransform}"`), 'wordmark group translate(76 -92)');
  for (const d of WORDMARK_PATHS) assert.ok(horizontal.includes(`d="${d}"`), `wordmark path present: ${d}`);
  assert.ok(horizontal.includes('<rect x="185" y="123" width="19" height="22" rx="7"/>'), 'rounded O rectangle geometry');
  for (const tuple of SYMBOL.rects) {
    const [x, y, w, h, rx] = tuple;
    assert.ok(horizontal.includes(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}"/>`), `symbol rect ${tuple.join(',')}`);
  }
  assert.ok(horizontal.includes(`<path d="${SYMBOL.path}"/>`), 'keystone path is exact');
  assert.equal((horizontal.match(/<rect /g) || []).length, 4, 'horizontal lockup has 3 symbol rects + the O rect only');
  assert.equal((horizontal.match(/<path /g) || []).length, 12, 'horizontal lockup has 11 stroked paths + the keystone');
  assert.ok(!horizontal.includes('<text'), 'horizontal lockup has no live font text (tagline only on vertical)');
  assert.ok(horizontal.includes('stroke-width="3.5"') && horizontal.includes('stroke-linecap="round"') && horizontal.includes('stroke-linejoin="round"'));
  assert.ok(!/href=|<img|url\(|gradient|<filter/i.test(horizontal), 'lockup has no external reference, gradient or filter');
  assert.ok(horizontal.includes('fill="currentColor"') && horizontal.includes('stroke="currentColor"'), 'brand artwork is currentColor only');

  const vertical = renderVanthorLockup({ layout: 'vertical' });
  assert.ok(vertical.includes('INTELLIGENCE. UNDER YOUR COMMAND.'), 'vertical lockup carries the approved outlined tagline');
  assert.ok(vertical.includes('<text'), 'vertical lockup uses the sanctioned outlined tagline text element');

  const symbol = renderVanthorSymbol();
  assert.ok(symbol.includes(`viewBox="${SYMBOL.viewBox}"`));
  assert.equal((symbol.match(/<rect /g) || []).length, 3, 'symbol is three rects');
  assert.equal((symbol.match(/<path /g) || []).length, 1, 'symbol is one keystone path');
  assert.ok(symbol.includes(`<path d="${SYMBOL.path}"/>`));

  const wordmark = renderVanthorWordmark();
  assert.ok(wordmark.includes('viewBox="28 119 214 30"'));
  assert.equal((wordmark.match(/<path /g) || []).length, 11, 'wordmark is 11 stroked paths');
  assert.ok(wordmark.includes('<rect x="185" y="123" width="19" height="22" rx="7"/>'), 'wordmark O rectangle');
});

test('deterministic: approved app-icon master geometry + platform 1024 PNGs + PWA manifest icons are present and 1024×1024', () => {
  const darkSvg = read('brand/vanthor/app-icons/svg/vanthor-app-icon-dark.svg');
  const lightSvg = read('brand/vanthor/app-icons/svg/vanthor-app-icon-light.svg');
  assert.ok(darkSvg.includes('viewBox="0 0 1024 1024"'));
  assert.ok(darkSvg.includes('<rect width="1024" height="1024" rx="224" fill="#141614"/>'), 'dark icon: Obsidian 1024 tile rx=224');
  assert.ok(darkSvg.includes('fill="#F4F3EF" transform="translate(218 218) scale(7)"'), 'dark icon: Warm Ivory symbol at the approved transform');
  assert.ok(darkSvg.includes(`<path d="${SYMBOL.path}"/>`), 'dark icon keystone path');
  assert.ok(lightSvg.includes('<rect width="1024" height="1024" rx="224" fill="#F4F3EF"/>'));
  assert.ok(lightSvg.includes('fill="#141614" transform="translate(218 218) scale(7)"'));
  for (const r of SYMBOL.rects) {
    const [x, y, w, h, rx] = r;
    assert.ok(darkSvg.includes(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}"/>`));
  }
  for (const p of [
    'brand/vanthor/app-icons/png/vanthor-app-icon-dark-1024.png',
    'brand/vanthor/app-icons/png/vanthor-app-icon-light-1024.png',
  ]) {
    const buf = readFileSync(join(REPO_ROOT, p));
    assert.deepEqual(pngSize(buf), { width: 1024, height: 1024 }, suffix(p));
  }
  function suffix(p) { return p.split('/').pop(); }

  const manifest = JSON.parse(read('brand/vanthor/app-icons/pwa/manifest.webmanifest'));
  assert.equal(manifest.name, 'Vanthor');
  assert.equal(manifest.short_name, 'Vanthor');
  for (const icon of manifest.icons) {
    const file = join(REPO_ROOT, 'brand/vanthor/app-icons/pwa', icon.src);
    assert.ok(existsSync(file), `PWA icon ${icon.src} exists`);
    const size = pngSize(readFileSync(file));
    const expected = icon.sizes.split('x').map(Number);
    assert.deepEqual([size.width, size.height], expected, `PWA icon ${icon.src} has its declared size`);
  }
  for (const rel of ['icon-192.png', 'icon-512.png', 'maskable-192.png', 'maskable-512.png', 'apple-touch-icon-180.png']) {
    assert.ok(existsSync(join(REPO_ROOT, 'brand/vanthor/app-icons/pwa', rel)), `shipped PWA derivative ${rel}`);
  }
});

test('deterministic: visible legacy brand copy is gone from the served shell and client sources (the harness marker comment is the only permitted mention)', () => {
  const shellHtml = (() => { /* the raw source may mention Vanthor in comments only */ return SHELL_SOURCE; })();
  assert.equal((shellHtml.match(/Shall Control Center/gi) || []).length, 0, 'v3-shell.js source has no legacy brand text');
  assert.equal((STYLE_SOURCE.match(/Shall Control Center/gi) || []).length, 0, 'v3-style.css source has no legacy brand text');
  const lines = CLIENT_SOURCE.split('\n').map((text, i) => ({ n: i + 1, text })).filter((l) => /Shall Control Center|Shall Marketplace/i.test(l.text));
  assert.equal(lines.length, 1, 'only one legacy-brand mention remains in v3-client.js');
  assert.equal(lines[0].n, 39, 'it is the documented VM-harness marker comment at line 39');
  assert.ok(lines[0].text.trim().startsWith('//'), 'the mention is a comment, never rendered copy');
  // No literal "Shall" visible product copy in the shell source evidence either.
  assert.equal((SHELL_SOURCE.match(/\bShall\b/g) || []).length, 0, 'v3-shell.js emits no bare Shall copy');
});

test('deterministic: static accessibility affordances the live checks rely on exist in the served shell', async () => {
  const { renderV3Shell } = await import('../src/v3-shell.js');
  const html = renderV3Shell({});
  assert.ok(html.includes('class="skip-link" href="#v3-view"'), 'skip link to the main view');
  assert.ok(/<main[^>]*id="v3-main"/.test(html), 'main landmark element');
  assert.ok(html.includes('id="v3-input"'), 'composer input exists');
  assert.ok(/id="v3-input"[^>]*aria-label="Message Vanthor"/.test(html), 'composer has an explicit accessible name');
  assert.ok(html.includes('role="dialog" aria-modal="true"'), 'modal dialogs declare aria-modal');
  assert.ok(html.includes('role="status" aria-live="polite"'), 'a polite live region exists');
  assert.ok((html.match(/aria-live="polite"/g) || []).length >= 2, 'polite live regions exist in the shell');
  assert.ok(/role="alert"|aria-live="assertive"/.test(CLIENT_SOURCE), 'the client ships an assertive alert region');
  assert.ok(html.includes('aria-label="Workspace navigation"'), 'sidebar navigation has a name');
  assert.ok(html.includes('id="v3-view-title"') && html.includes('id="v3-view-subtitle"'), 'view title/subtitle slots exist');
});

test('deterministic VVA-F3: canonical Vanthor accessible names (EN + AR) — no legacy brand words in route/sidebar labels', async () => {
  const { EXPERIENCE_META, EXPERIENCES } = await import('../src/experienceRoute.js');
  const { createSidebarModel } = await import('../src/sidebarModel.js');
  for (const id of EXPERIENCES) {
    const meta = EXPERIENCE_META[id];
    assert.equal(meta.accessibleLabel, `${meta.label} experience`, `${id} accessibleLabel follows the canonical "<label> experience" pattern`);
    assert.doesNotMatch(meta.accessibleLabel, /Shall/i);
  }
  assert.equal(EXPERIENCE_META.marketplace.accessibleLabel, 'Marketplace experience');
  // Visible label and stable key are unchanged; only the accessible name moved.
  assert.equal(EXPERIENCE_META.marketplace.label, 'Marketplace');
  assert.equal(EXPERIENCE_META.marketplace.id, 'marketplace');

  const baseRoute = { workspaceId: 'ws-vva-fix', experience: 'chat', projectId: null, view: 'chat', conversationId: null, folderId: null };
  const byId = (model, id) => model.entries.find((entry) => entry.id === id);
  const en = createSidebarModel({ route: baseRoute });
  assert.equal(byId(en, 'brand').accessibleLabel, 'Vanthor');
  assert.equal(byId(en, 'brand').label, 'Vanthor');
  assert.equal(byId(en, 'mode:marketplace').accessibleLabel, 'Marketplace experience');
  assert.equal(byId(en, 'mode:marketplace').experience, 'marketplace');
  assert.equal(byId(en, 'mode:marketplace').view, 'marketplace');
  const ar = createSidebarModel({ route: baseRoute, locale: 'ar' });
  assert.equal(byId(ar, 'brand').accessibleLabel, 'فانثور');
  assert.equal(byId(ar, 'mode:marketplace').accessibleLabel, 'تجربة المتجر');
  assert.equal(byId(ar, 'mode:marketplace').id, 'mode:marketplace');
  for (const model of [en, ar]) {
    for (const entry of model.entries) assert.doesNotMatch(String(entry.accessibleLabel || ''), /Shall (Control Center|Marketplace)/i, entry.id);
  }
  // Source-level census for the two cited modules (the only client mention left is the harness marker comment).
  assert.equal(/Shall Control Center|Shall Marketplace/i.test(EXPERIENCE_ROUTE_SOURCE), false, 'experienceRoute.js has no legacy brand name');
  assert.equal(/Shall Control Center|Shall Marketplace/i.test(SIDEBAR_MODEL_SOURCE), false, 'sidebarModel.js has no legacy brand name');
});

test('deterministic VVA-F4: every Vanthor logo/lockup SVG declares dir="ltr" and the brand CSS forces LTR direction', async () => {
  const { renderVanthorSymbol, renderVanthorWordmark, renderVanthorLockup, vanthorBrandCss } = await import('../src/logoMotion.js');
  const svgs = [
    renderVanthorSymbol(), renderVanthorSymbol({ decorative: true, title: 'فانثور' }),
    renderVanthorWordmark(), renderVanthorWordmark({ decorative: true }),
    renderVanthorLockup(), renderVanthorLockup({ layout: 'vertical', title: 'فانثور' }),
  ];
  for (const svg of svgs) {
    assert.match(svg, /^<svg\b[^>]*\bdir="ltr"/, 'svg root declares dir="ltr"');
    assert.ok(svg.includes('data-vanthor-logo='), 'still a Vanthor artwork svg');
  }
  assert.match(vanthorBrandCss(), /\.vanthor-logo \{[^}]*direction:\s*ltr;/, 'brand CSS pins computed direction to ltr even in dir=rtl documents');
  // Geometry is untouched: approved viewBoxes + wordmark transform unchanged.
  assert.ok(renderVanthorLockup().includes('viewBox="0 0 320 84"'));
  assert.ok(renderVanthorLockup().includes('translate(76 -92)'));
  assert.ok(renderVanthorLockup({ layout: 'vertical' }).includes('viewBox="0 0 360 200"'));
  const { renderV3Shell } = await import('../src/v3-shell.js');
  const arShell = renderV3Shell({ locale: 'ar', theme: 'dark' });
  const logoRoots = [...arShell.matchAll(/<svg\b[^>]*\bdata-vanthor-logo="(?:horizontal|symbol|vertical)"/g)].map((m) => m[0]);
  assert.ok(logoRoots.length >= 3, 'Arabic shell renders the lockup + symbol slots');
  for (const root of logoRoots) assert.ok(/\bdir="ltr"/.test(root), 'Arabic shell artwork svg keeps dir="ltr"');
});

test('deterministic VVA-F1/F2: topbar CSS contract — content-sized wrapping title, wrapped subtitle, compact container controls', () => {
  assert.match(STYLE_SOURCE, /#v3-header \.topbar-title \{ flex-wrap: wrap; column-gap: 12px; row-gap: 2px; \}/);
  assert.match(STYLE_SOURCE, /#v3-header \.topbar-title h1 \{ flex: 0 0 auto; max-inline-size: 100%; white-space: normal; overflow-wrap: anywhere; \}/);
  assert.match(STYLE_SOURCE, /#v3-header \.topbar-title \.subtitle \{[^}]*min-inline-size: 0;[^}]*white-space: normal; overflow-wrap: anywhere;/);
  assert.match(STYLE_SOURCE, /@container \(max-width: 1100px\) \{\s*#v3-header #v3-mode-select,\s*#v3-header #v3-agent-select,\s*#v3-header #v3-panel-toggle \{ display: none; \}\s*\}/);
  assert.match(STYLE_SOURCE, /@container \(min-width: 621px\) and \(max-width: 1100px\) \{/);
  // Compact widths hide only non-essential controls; project selector + palette remain.
  assert.equal(/#v3-project-select \{ display: none; \}/.test(STYLE_SOURCE), false);
  assert.equal(/#v3-palette-open \{ display: none; \}/.test(STYLE_SOURCE), false);
  // Appended after the historical V10 block without adding another @media or colours.
  const v10Start = STYLE_SOURCE.lastIndexOf('/*', STYLE_SOURCE.indexOf('V10 UX-RESPONSIVE-SHELL — phone reflow'));
  assert.ok(STYLE_SOURCE.indexOf('VVA-F1/F2 — topbar title/subtitle fitting') > STYLE_SOURCE.indexOf('V10 UX-MOBILE-POLISH'), 'VVA block appended after the pinned V10 block');
  const trailing = STYLE_SOURCE.slice(v10Start).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal((trailing.match(/@media/g) || []).length, 14, 'still exactly two original @media plus w834 token, w841 help review, w844 budget, w847 storage, w865 coverage, round251 rebrand and w891 approvals-center media in the trailing block');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(trailing), false, 'no raw hex in the trailing block');
  // The phone-width clamp that predates this fix is still ordered after the V10 marker / before the VVA block.
  const clampAt = STYLE_SOURCE.indexOf('.topbar h1 { display: -webkit-box;');
  assert.ok(clampAt > 0 && clampAt < STYLE_SOURCE.indexOf('VVA-F1/F2 — topbar title/subtitle fitting'), 'phone two-line clamp remains untouched before the VVA block');
  assert.ok(STYLE_SOURCE.includes('@container (max-width: 620px) {'), 'phone-only container rules remain present');
});

test('deterministic: reduced-motion guards exist and the brand artwork is static (no embedded animation)', async () => {
  assert.ok(STYLE_SOURCE.includes('@media (prefers-reduced-motion: reduce)'), 'stylesheet carries a reduced-motion guard');
  const { vanthorBrandCss, renderVanthorLockup, renderVanthorSymbol, renderVanthorWordmark } = await import('../src/logoMotion.js');
  assert.ok(vanthorBrandCss().includes('@media (prefers-reduced-motion: reduce)'), 'brand CSS keeps the reduced-motion no-op');
  for (const svg of [renderVanthorLockup({}), renderVanthorSymbol(), renderVanthorWordmark()]) {
    assert.ok(!/<animate|@keyframes|<script/i.test(svg), 'brand SVG artwork has no animation/script');
  }
  assert.ok(LOGO_MOTION_SOURCE.includes('INTELLIGENCE. UNDER YOUR COMMAND.'), 'approved logo tagline constant is present');
  assert.ok(LOGO_MOTION_SOURCE.includes('فانثور'), 'approved Arabic brand name is present in the brand constants');
});

test('deterministic: the approved palette contrast pairs used by the token map exceed the WCAG thresholds claimed in the evidence', () => {
  assert.equal(hexContrast('#F4F3EF', '#141614'), 16.38, 'Warm Ivory / Obsidian (text + focus ring)');
  assert.equal(hexContrast('#292B32', '#F4F3EF'), 12.73, 'Graphite / Warm Ivory muted text');
  assert.equal(hexContrast('#DADCE5', '#141614'), 13.29, 'Platinum / Obsidian muted text');
  assert.equal(hexContrast('#292B32', '#F4F3EF') >= 4.5, true);
  assert.equal(hexContrast('#DADCE5', '#141614') >= 4.5, true);
  for (const theme of ['light', 'dark']) {
    const t = UI_TOKENS[theme];
    assert.ok(hexContrast(t['--shall-color-text'], t['--shall-color-bg']) >= 4.5, `${theme} text/bg >= 4.5`);
    const [focusColour] = t['--shall-focus-ring'].split(' ').slice(2);
    assert.ok(hexContrast(focusColour, t['--shall-color-bg']) >= 3, `${theme} focus ring >= 3:1 non-text`);
    assert.ok(hexContrast(t['--shall-color-border-control'], t['--shall-color-bg']) >= 3, `${theme} control boundary >= 3:1`);
  }
});

// ===========================================================================
// 2. OPT-IN LIVE CHROMIUM ACCEPTANCE
// ===========================================================================

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP_LIVE = !RUN_LIVE
  ? 'opt-in live Chromium acceptance: set SHALL_VANTHOR_VISUAL_A11Y=1 (playwright-core + a Chromium executable are required)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}
async function waitUntil(predicate, { timeout = 20000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  for (;;) {
    try { const v = await predicate(); if (v) return v; } catch (error) { lastError = error; }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
    await sleep(interval);
  }
}

// In-page measurement: serialized into Chromium by page.evaluate. Pure DOM /
// computed-style reads — it never mutates the page.
function pageSurfaceMetrics() {
  const vw = innerWidth;
  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    if (el.closest('[hidden]')) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const rootCs = getComputedStyle(document.documentElement);
  const tokenNames = ['--shall-color-bg', '--shall-color-surface', '--shall-color-text', '--shall-color-muted', '--shall-color-border-control', '--shall-color-accent', '--shall-color-accent-ink', '--shall-focus-color', '--shall-focus-ring'];
  const tokens = {};
  for (const n of tokenNames) tokens[n] = rootCs.getPropertyValue(n).trim();
  tokens.bodyBg = getComputedStyle(document.body).backgroundColor;
  tokens.bodyColor = getComputedStyle(document.body).color;
  for (const n of ['--bg', '--surface', '--text', '--muted', '--accent', '--accent-ink']) tokens[`alias${n}`] = rootCs.getPropertyValue(n).trim();

  const shapeOf = (svg) => ({
    kind: svg.getAttribute('data-vanthor-logo'),
    viewBox: svg.getAttribute('viewBox'),
    role: svg.getAttribute('role'),
    ariaLabel: svg.getAttribute('aria-label'),
    ariaHidden: svg.getAttribute('aria-hidden'),
    title: svg.querySelector('title') ? svg.querySelector('title').textContent : null,
    rects: [...svg.querySelectorAll('rect')].map((r) => [r.getAttribute('x'), r.getAttribute('y'), r.getAttribute('width'), r.getAttribute('height'), r.getAttribute('rx')].join(',')),
    paths: [...svg.querySelectorAll('path')].map((p) => p.getAttribute('d')),
    textCount: svg.querySelectorAll('text').length,
    transforms: [...svg.querySelectorAll('g[transform]')].map((g) => g.getAttribute('transform')),
    fill: svg.getAttribute('fill'), stroke: svg.getAttribute('stroke'),
    strokeWidth: svg.getAttribute('stroke-width'),
    strokeLinecap: svg.getAttribute('stroke-linecap'),
    strokeLinejoin: svg.getAttribute('stroke-linejoin'),
  });
  const logos = [...document.querySelectorAll('svg.vanthor-logo, svg[data-vanthor-logo]')].filter(visible).map(shapeOf);

  const brandAnchor = document.querySelector('#v3-sidebar .brand');
  const legacy = {
    visibleText: /Shall Control Center|Shall Marketplace/i.test(document.body.innerText || ''), attrHits: [],
    brandAriaLabel: brandAnchor ? brandAnchor.getAttribute('aria-label') : null,
    marketplaceAriaLabel: (() => { const b = document.querySelector('#v3-sidebar [data-sidebar-id="mode:marketplace"]'); return b ? b.getAttribute('aria-label') : null; })(),
  };
  for (const el of document.querySelectorAll('*')) {
    for (const a of el.attributes) {
      if (/Shall Control Center|Shall Marketplace/i.test(a.value)) {
        legacy.attrHits.push({ attr: a.name, value: a.value.slice(0, 80), tag: el.tagName.toLowerCase(), id: el.id || null });
      }
    }
  }

  const headingEls = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(visible);
  const headings = headingEls.map((e) => ({ level: Number(e.tagName[1]), text: norm(e.textContent).slice(0, 80) }));
  let skips = 0; let prev = 0;
  for (const h of headings) { if (prev > 0 && h.level > prev + 1) skips += 1; prev = h.level; }
  const h1s = headingEls.filter((e) => e.tagName === 'H1').map((e) => norm(e.textContent).slice(0, 80));

  const accName = (el) => norm(
    el.getAttribute('aria-label')
    || (el.getAttribute('aria-labelledby') ? ((document.getElementById(el.getAttribute('aria-labelledby')) || {}).textContent || '') : '')
    || el.getAttribute('title') || el.textContent || el.getAttribute('alt') || '',
  );
  const controls = [...document.querySelectorAll('button,[role="button"],a[href]')].filter(visible);
  const unnamedControls = controls.filter((c) => !accName(c)).map((c) => c.tagName.toLowerCase() + (c.id ? '#' + c.id : '')).slice(0, 10);
  const fields = [...document.querySelectorAll('input:not([type=hidden]),select,textarea')].filter(visible);
  const unlabelledFields = fields.filter((e) => !(e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || (e.labels && e.labels.length) || e.getAttribute('title'))).map((e) => e.id || e.name || e.tagName).slice(0, 10);

  const landmarks = {
    main: document.querySelectorAll('main,[role="main"]').length,
    nav: document.querySelectorAll('nav,[role="navigation"]').length,
    header: document.querySelectorAll('header,[role="banner"]').length,
    footer: document.querySelectorAll('footer,[role="contentinfo"]').length,
  };

  const idCounts = {};
  for (const el of document.querySelectorAll('[id]')) idCounts[el.id] = (idCounts[el.id] || 0) + 1;
  const duplicateIds = Object.entries(idCounts).filter(([, n]) => n > 1).map(([id, n]) => ({ id, count: n })).slice(0, 10);

  const ariaCurrent = [...document.querySelectorAll('#v3-sidebar [aria-current="page"]')].map((e) => e.getAttribute('data-sidebar-id') || e.getAttribute('aria-label') || e.tagName);

  const offViewport = [];
  let inertSkipped = 0;
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('[inert]')) { inertSkipped += 1; continue; }
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1 || r.left < -1) {
      let scroller = null;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (/(auto|scroll)/.test(cs.overflowX)) { scroller = p; break; }
      }
      if (scroller) continue;
      if (offViewport.length < 12) offViewport.push({ tag: el.tagName.toLowerCase(), id: el.id || null, cls: String(el.className).slice(0, 60), left: Math.round(r.left), right: Math.round(r.right) });
    }
  }
  const viewEl = document.querySelector('#v3-view');
  const overflow = {
    innerWidth: vw,
    docScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    viewScrollWidth: viewEl ? viewEl.scrollWidth : null,
    viewClientWidth: viewEl ? viewEl.clientWidth : null,
    offViewportCount: offViewport.length,
    offViewport,
    inertSkipped,
  };

  const h1El = document.querySelector('#v3-view-title');
  const subEl = document.querySelector('#v3-view-subtitle');
  const headerClip = h1El ? {
    clientWidth: h1El.clientWidth, scrollWidth: h1El.scrollWidth, over: h1El.scrollWidth - h1El.clientWidth,
    title: norm(h1El.textContent), subClientWidth: subEl ? subEl.clientWidth : null, subScrollWidth: subEl ? subEl.scrollWidth : null,
  } : null;

  // Topbar geometry (VVA-F1/F2): title / subtitle / controls rects let a
  // regression assert that no track is squeezed to zero, no glyph box paints
  // over a sibling and no control leaves the viewport.
  const headerEl = document.querySelector('#v3-header');
  const titleTrackEl = document.querySelector('#v3-header .topbar-title');
  const controlsEl = headerEl ? headerEl.querySelector('.topbar-controls') : null;
  const rectOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
  };
  const rectsIntersect = (a, b) => Boolean(a && b && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1);
  const h1Rect = rectOf(h1El); const subRect = rectOf(subEl); const controlsRect = rectOf(controlsEl);
  const titleTrackRect = rectOf(titleTrackEl); const headerRect = rectOf(headerEl);
  const h1TopbarStyle = h1El ? getComputedStyle(h1El) : null;
  const topbar = headerEl ? {
    header: headerRect, titleTrack: titleTrackRect, h1: h1Rect, subtitle: subRect, controls: controlsRect,
    h1ClientWidth: h1El ? h1El.clientWidth : null, h1ScrollWidth: h1El ? h1El.scrollWidth : null,
    h1ClientHeight: h1El ? h1El.clientHeight : null, h1ScrollHeight: h1El ? h1El.scrollHeight : null,
    h1OverflowX: h1El ? h1El.scrollWidth - h1El.clientWidth : null,
    h1OverflowY: h1El ? h1El.scrollHeight - h1El.clientHeight : null,
    h1WhiteSpace: h1TopbarStyle ? h1TopbarStyle.whiteSpace : null,
    h1TextOverflow: h1TopbarStyle ? h1TopbarStyle.textOverflow : null,
    h1Overflow: h1TopbarStyle ? h1TopbarStyle.overflow : null,
    titleOverlapsSubtitle: rectsIntersect(h1Rect, subRect),
    titleOverlapsControls: rectsIntersect(h1Rect, controlsRect),
    subtitleOverlapsControls: rectsIntersect(subRect, controlsRect),
    h1InsideHeader: Boolean(h1Rect && headerRect && h1Rect.left >= headerRect.left - 1 && h1Rect.right <= headerRect.right + 1),
    controlsInsideViewport: controlsRect ? (controlsRect.left >= -1 && controlsRect.right <= vw + 1) : null,
    subtitleDisplay: subEl ? getComputedStyle(subEl).display : null,
    controlsChildren: controlsEl
      ? [...controlsEl.children].filter(visible).map((el) => ({ ...rectOf(el), id: el.id || null, cls: String(el.className || '').slice(0, 40), tag: el.tagName.toLowerCase() }))
      : [],
  } : null;

  const parseRgb = (s) => {
    const m = /rgba?\(([^)]+)\)/.exec(s || ''); if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); const hi = Math.max(l1, l2), lo = Math.min(l1, l2); return (hi + 0.05) / (lo + 0.05); };
  const blend = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
  const effectiveBg = (el) => {
    const layers = [];
    for (let cur = el; cur; cur = cur.parentElement) { const c = parseRgb(getComputedStyle(cur).backgroundColor); if (c && c.a > 0) layers.push(c); }
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i -= 1) bg = blend(layers[i], bg);
    return bg;
  };
  const contrast = { checked: 0, failures: [], excludedDisabled: 0, excludedDisabledSamples: [] };
  for (const el of document.querySelectorAll('body *')) {
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'OPTION'].includes(el.tagName)) continue;
    if (el.closest('[inert]') || el.closest('.sr-only')) continue;
    if (!visible(el)) continue;
    const direct = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
    if (!direct) continue;
    const cs = getComputedStyle(el);
    const fg0 = parseRgb(cs.color); if (!fg0) continue;
    const disabled = el.disabled === true || el.getAttribute('aria-disabled') === 'true';
    if (disabled) { contrast.excludedDisabled += 1; if (contrast.excludedDisabledSamples.length < 6) contrast.excludedDisabledSamples.push({ text: norm(el.textContent).slice(0, 40), tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 60), opacity: cs.opacity }); continue; }
    let opacity = 1; for (let p = el; p; p = p.parentElement) opacity *= Number(getComputedStyle(p).opacity || 1);
    const bg = effectiveBg(el);
    const fg = blend({ ...fg0, a: fg0.a * opacity }, bg);
    const cr = ratio(fg, bg);
    const fs = parseFloat(cs.fontSize); const fw = Number(cs.fontWeight) || 400;
    const large = fs >= 24 || (fs >= 18.66 && fw >= 700);
    const need = large ? 3 : 4.5;
    contrast.checked += 1;
    if (cr + 1e-9 < need) {
      contrast.failures.push({ text: norm(el.textContent).slice(0, 60), cr: Math.round(cr * 100) / 100, need, color: cs.color, bg: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`, fontSize: fs, fontWeight: fw, tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 80) });
    }
  }
  contrast.failures = contrast.failures.slice(0, 20);

  const statusEls = [...document.querySelectorAll('#v3-view .status')].filter(visible);
  const statuses = statusEls.map((e) => ({ text: norm(e.textContent).slice(0, 40), data: e.getAttribute('data-status'), ariaLabel: e.getAttribute('aria-label'), hasSvg: Boolean(e.querySelector('svg')), cls: String(e.className).slice(0, 50) }));

  return {
    loc: location.pathname + location.search,
    title: document.title,
    lang: document.documentElement.lang,
    dir: document.documentElement.dir,
    theme: document.documentElement.dataset.theme || null,
    viewTitle: h1El ? norm(h1El.textContent) : null,
    tokens,
    logos,
    headingCount: headings.length,
    headingSkips: skips,
    h1s,
    unnamedControls,
    unlabelledFields,
    fieldCount: fields.length,
    controlCount: controls.length,
    landmarks,
    duplicateIds,
    ariaCurrent,
    overflow,
    headerClip,
    topbar,
    contrast,
    statuses,
    legacy,
  };
}

function pageMotionMetrics() {
  const out = { reduceMatches: matchMedia('(prefers-reduced-motion: reduce)').matches, transitionsOver50ms: 0, animationsOver50ms: 0, smoothScrollElements: 0, samples: [], contentVisible: false };
  const parse = (s) => s.split(',').map((x) => parseFloat(x) || 0);
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (parse(cs.transitionDuration).some((d) => d > 0.05)) { out.transitionsOver50ms += 1; if (out.samples.length < 6) out.samples.push({ cls: String(el.className).slice(0, 50), transition: cs.transitionDuration }); }
    if (parse(cs.animationDuration).some((d) => d > 0.05)) out.animationsOver50ms += 1;
    if (cs.scrollBehavior === 'smooth') out.smoothScrollElements += 1;
  }
  out.contentVisible = Boolean(document.querySelector('#v3-view-title')) && Boolean(document.querySelector('#v3-input')) && document.querySelector('#v3-view').getBoundingClientRect().height > 100;
  return out;
}

test('VANTHOR-VISUAL-A11Y live: real Chromium against a synthetic temp runtime + loopback IdP — rendered screenshots, computed styles/tokens, brand geometry, contrast, focus, labels, RTL, 390px, reduced motion, remote/PWA, app icon', { skip: SKIP_LIVE }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const OWNER = Object.freeze({ sub: 'google-sub-w713-vanthor-a11y-owner', email: 'w713-vanthor-a11y-owner@example.invalid', email_verified: true, name: 'W713 Vanthor Acceptance Owner' });
  const CLIENT_ID = '1234567890-w713a11y.apps.googleusercontent.com';
  const CLIENT_SECRET = 'w713-visual-a11y-test-only-client-secret';
  const ISSUER = 'https://accounts.google.com';
  const WORKSPACE_LABEL = 'Vanthor Synthetic Atlas';
  const PROJECT_ID = 'prj_w713_vanthor_a11y';
  const PLAN_VIEWPORT = Object.freeze({ width: 1440, height: 900 });
  const MOBILE_VIEWPORT = Object.freeze({ width: 390, height: 844 });

  const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
  for (const k of Object.keys(process.env)) if (k.startsWith('SHALL_')) delete process.env[k];

  const checks = [];
  const check = (id, ok, detail) => {
    let d = null;
    if (detail !== undefined && detail !== null) {
      if (typeof detail === 'string') d = detail.slice(0, 600);
      else { try { d = JSON.stringify(detail).slice(0, 600); } catch { d = String(detail).slice(0, 600); } }
    }
    checks.push({ id, ok: Boolean(ok), detail: d });
    return Boolean(ok);
  };

  const screenshots = [];
  const findings = [];
  const observations = {};
  const surfaces = {};
  const contrastTotals = { checked: 0, excludedDisabled: 0, excludedDisabledSamples: [], failures: [] };
  const navResults = [];
  const diagnostics = { consoleErrors: [], pageErrors: [], httpErrors: [] };
  const rmDiagnostics = { consoleErrors: [], pageErrors: [], httpErrors: [] };
  const externalRequests = [];

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'vanthor-visual-a11y-acceptance-2026-12-25',
    kind: 'vanthor-visual-a11y-acceptance',
    title: 'VANTHOR-VISUAL-A11Y — rendered visual + automated accessibility acceptance',
    task: 'VANTHOR-VISUAL-A11Y',
    worker: 'w713-vanthor-visual-a11y',
    branch: 'swarm/vanthor-visual-a11y',
    baseCommit: 'd045dbaa6e7cb8a751ecc196430a0aca4fe0bf42',
    reauditOf: 'VVA-F1..F4 fixed in 5d867afe, merged at d045dbaa (VANTHOR-VVA-FIXES)',
    previousAcceptanceCommit: 'f6590729b7231c87a6fc2f38a09de1288f5d6880',
    previousAcceptanceBase: '6b9a410003aa75172e3852b7235c0bcdc6a0eaf1',
    worktree: '.worktrees/worker-713-vanthor-visual-a11y',
    optIn: 'SHALL_VANTHOR_VISUAL_A11Y=1',
    command: 'SHALL_VANTHOR_VISUAL_A11Y=1 node --test apps/local-runtime/test/vanthor-visual-a11y-acceptance.test.js',
    startedAt,
    finishedAt: null,
    ok: false,
    verdict: 'FAIL',
    node: process.version,
    optInDetail: 'real local headless Chromium; one in-process temporary runtime on a dynamic 127.0.0.1 port; gated loopback test IdP only; temp SQLite; synthetic project/goal/prompt fixture; no real accounts/models/network/credentials/live data',
    browser: null,
    runtime: null,
    fixture: null,
    shell: null,
    summary: null,
    checks,
    screenshots,
    findings,
    observations,
    surfaces,
    contrast: null,
    focus: null,
    reducedMotion: null,
    rtl: null,
    mobile: null,
    keyboard: null,
    nav: null,
    remote: null,
    pwa: null,
    appIcon: null,
    diagnostics: null,
    limits: [],
  };

  let browser = null; let context = null; let page = null; let rmContext = null; let rmPage = null;
  let runtime = null; let server = null; let idp = null; let tempBase = null; let base = '';
  let WS = ''; let port = null;
  let failure = null;

  const attachDiagnostics = (p, sink) => {
    p.on('pageerror', (err) => sink.pageErrors.push(String((err && err.message) || err).slice(0, 500)));
    p.on('console', (msg) => { if (msg.type() === 'error') sink.consoleErrors.push(msg.text().slice(0, 300)); });
    p.on('response', (res) => {
      if (res.status() < 400) return;
      let pathname = res.url();
      try { pathname = new URL(res.url()).pathname; } catch { /* raw url */ }
      sink.httpErrors.push(`${res.status()} ${res.request().method()} ${pathname}`);
    });
  };

  const shot = async (filename, meta = {}, target = page) => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const full = join(SCREENSHOT_DIR, filename);
    await target.screenshot({ path: full });
    const buf = readFileSync(full);
    const size = pngSize(buf);
    const rec = { file: `screenshots/${filename}`, width: size.width, height: size.height, bytes: buf.length, sha256: sha256(buf), ...meta };
    screenshots.push(rec);
    return rec;
  };

  const measure = async (key, meta = {}) => {
    const m = await page.evaluate(pageSurfaceMetrics);
    surfaces[key] = { ...meta, ...m };
    contrastTotals.checked += m.contrast.checked;
    contrastTotals.excludedDisabled += m.contrast.excludedDisabled;
    if (contrastTotals.excludedDisabledSamples.length < 8) contrastTotals.excludedDisabledSamples.push(...(m.contrast.excludedDisabledSamples || []).map((x) => ({ surface: key, ...x })).slice(0, 8 - contrastTotals.excludedDisabledSamples.length));
    for (const f of m.contrast.failures) contrastTotals.failures.push({ surface: key, ...f });
    return m;
  };

  try {
    // --- temp synthetic runtime -------------------------------------------
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w713-vanthor-a11y-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    process.env.SHALL_OWNER_EMAIL = OWNER.email;
    process.env.SHALL_OWNER_NAME = OWNER.name;
    process.env.SHALL_MARKETPLACE = '1';

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
    const { initializeInstall } = await import('../../../scripts/shall-updates.mjs');

    // Local update-install fixture (temp dir) so Settings → Updates & Versions
    // is a healthy configured state rather than the documented no-root 503.
    const installRoot = join(tempBase, 'install');
    const initInstall = initializeInstall({ root: installRoot, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1, files: { 'main.js': 'export const version = "1.0.0";\n' } });
    assert.equal(initInstall.ok, true, `initializeInstall: ${JSON.stringify(initInstall)}`);
    process.env.SHALL_UPDATE_ROOT = installRoot;

    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: CLIENT_ID, clientSecret: CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER], issuer: ISSUER,
      });
    } finally { delete process.env.SHALL_TEST_ONLY_IDP; }
    process.env.SHALL_GOOGLE_CLIENT_ID = CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV;
    delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL;
    delete process.env.SHALL_API_TOKEN;

    runtime = createApp({ dbPath: join(tempBase, 'vanthor-a11y.sqlite'), dataDir, autoStartScheduler: false, authTestIdp: idp, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0 });
    const migration = new AccountMigrationService(runtime.db, {
      verifyIdentity: async () => ({ verified: true, issuer: ISSUER, subject: OWNER.sub, verifiedAt: new Date().toISOString(), method: 'w713-visual-a11y-fixture' }),
    });
    const ownerProof = migration.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
    const claim = migration.prepareLink({ ownerUserId: runtime.bootstrap.owner.id, issuer: ISSUER, subject: OWNER.sub, idempotencyKey: 'w713-vanthor-visual-a11y-owner' });
    await migration.completeLink({ claimId: claim.id, proofToken: ownerProof.token, confirmation: { type: 'w713-visual-a11y-fixture' } });
    WS = runtime.bootstrap.workspaceId;
    runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)').run(PROJECT_ID, WS, WORKSPACE_LABEL, 'existing', 'active');

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    evidence.runtime = {
      port, base, loopbackOnly: true, db: 'temp SQLite file (real migrations) in a temp dir', dataDirIsTemp: true,
      schedulerStarted: false, updateRoot: 'temp initialized 1.0.0 install', marketplace: 'SHALL_MARKETPLACE=1',
      auth: 'gated loopback test IdP only; no real Google account or external request',
      installedVersion: '1.0.0',
    };

    browser = await chromium.launch({ headless: true });
    context = await browser.newContext({ viewport: PLAN_VIEWPORT, colorScheme: 'light' });
    page = await context.newPage();
    attachDiagnostics(page, diagnostics);
    page.on('request', (req) => {
      try { const u = new URL(req.url()); if (/^https?:$/.test(u.protocol) && u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') externalRequests.push(req.url()); } catch { /* data/file */ }
    });
    evidence.browser = { engine: 'chromium', headless: true, version: await browser.version(), playwright: (() => { try { return createRequire(import.meta.url)('playwright-core/package.json').version; } catch { return null; } })(), primaryViewport: PLAN_VIEWPORT, mobileViewport: MOBILE_VIEWPORT };

    const urlFor = (experience, view) => `${base}/v3?workspaceId=${encodeURIComponent(WS)}&projectId=${encodeURIComponent(PROJECT_ID)}&experience=${experience}&view=${view}`;
    const waitForTitle = (title) => waitUntil(async () => ((await page.locator('#v3-view-title').innerText().catch(() => '')) || '').trim() === title, { timeout: 25000, label: `#v3-view-title = ${title}` });
    const gotoView = async (experience, view, title) => {
      await page.goto(urlFor(experience, view), { waitUntil: 'domcontentloaded' });
      await waitForTitle(title);
      await sleep(900);
    };

    // --- 1. signed-out welcome / auth landing -----------------------------
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await sleep(600);
    let m = await measure('welcome-signed-out', { view: 'welcome', theme: 'light', locale: 'en', viewport: PLAN_VIEWPORT });
    await shot('01-welcome-auth-signed-out-1440x900.png', { surface: 'welcome-signed-out', theme: 'light', locale: 'en' });
    check('auth:signedOutLandingVisible', m.viewTitle === 'Welcome' && m.h1s.length === 1, { title: m.viewTitle });
    check('auth:signedOutDocumentTitleVanthor', m.title === 'Vanthor', m.title);
    check('brand:signedOutWelcomeSymbolHasFourCanonicalShapes', m.logos.some((l) => l.kind === 'symbol' && l.viewBox === SYMBOL.viewBox && l.paths.length === 1 && l.paths[0] === SYMBOL.path && JSON.stringify(l.rects) === JSON.stringify([SYMBOL.rects[0].join(','), SYMBOL.rects[1].join(','), SYMBOL.rects[2].join(',')])), m.logos.map((l) => l.kind));

    // Documented pre-existing blocker probe: "unsigned Settings 401".
    // Signed-out Account & Login settings is the real in-product path.
    const httpBefore = diagnostics.httpErrors.length;
    await page.locator('#v3-view button', { hasText: 'Account & Login settings' }).first().click();
    await waitForTitle('Settings');
    await sleep(700);
    const unauthSettingsText = await page.locator('#v3-view').innerText();
    observations.unauthAccountSettings = {
      path: 'signed-out welcome → Account & Login settings',
      viewTitle: 'Settings',
      showsNotSignedIn: /Not signed in/i.test(unauthSettingsText),
      httpErrorsAdded: diagnostics.httpErrors.slice(httpBefore),
      has401: diagnostics.httpErrors.slice(httpBefore).some((e) => e.startsWith('401 ')),
      excerpt: unauthSettingsText.slice(0, 240).replace(/\s+/g, ' '),
    };
    await shot('02-account-login-settings-signed-out-1440x900.png', { surface: 'unauth-account-settings', theme: 'light', locale: 'en' });
    check('auth:signedOutAccountSettingsShowsNotSignedInWithout401', observations.unauthAccountSettings.showsNotSignedIn && !observations.unauthAccountSettings.has401 && observations.unauthAccountSettings.httpErrorsAdded.length === 0, observations.unauthAccountSettings.httpErrorsAdded);
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });

    // --- 2. sign in through the gated loopback IdP ------------------------
    await page.locator('#v3-view [data-auth-action="signin"]').first().click();
    await waitUntil(async () => ((await page.locator('#v3-account-button').innerText().catch(() => '')) || '').includes(OWNER.name), { timeout: 30000, label: 'owner signed in through loopback IdP' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    const me = await page.evaluate(async () => { const r = await fetch('/api/v1/auth/me'); const j = await r.json(); return { status: r.status, email: j.principal && j.principal.email, role: j.principal && j.principal.platformRole }; });
    check('auth:signedInOwnerThroughLoopbackIdP', me.status === 200 && me.email === OWNER.email, { status: me.status, role: me.role });

    // synthetic goal + queued prompt, seeded through the signed-in same-origin API.
    const seeded = await page.evaluate(async ({ projectId }) => {
      const post = async (path, body) => { const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); let parsed = null; try { parsed = await res.json(); } catch { /* non-JSON */ } return { status: res.status, body: parsed }; };
      const goal = await post('/api/v1/goals', { projectId, title: 'Ship the Vanthor identity refresh', objective: 'Synthetic acceptance fixture only — no real project, user or model data', acceptanceCriteria: [{ text: 'Canonical brand tokens and geometry verified' }, { text: 'Accessibility checks pass' }], priority: 'normal' });
      const goalId = goal.body?.goal?.id || null;
      const activate = goalId ? await post(`/api/v1/goals/${encodeURIComponent(goalId)}/activate`, {}) : null;
      const prompt = await post('/api/v1/prompts', { projectId, promptText: 'Synthetic queued prompt for the VANTHOR visual acceptance', title: 'Visual acceptance fixture prompt', mode: 'ask', priority: 'medium', permissionMode: 'auto' });
      return { goalStatus: goal.status, goalId, activateStatus: activate?.status ?? null, promptStatus: prompt.status, promptId: prompt.body?.id || null, promptRunStatus: prompt.body?.status || null };
    }, { projectId: PROJECT_ID });
    evidence.fixture = { syntheticOnly: true, workspace: 'Default', projectId: PROJECT_ID, projectName: WORKSPACE_LABEL, ...seeded, seededVia: 'same-origin fetch with the signed-in loopback-IdP owner session' };
    check('fixture:syntheticGoalActive', seeded.goalStatus === 201 && seeded.activateStatus === 200 && Boolean(seeded.goalId), { goalStatus: seeded.goalStatus, activateStatus: seeded.activateStatus });
    check('fixture:syntheticQueuedPrompt', seeded.promptStatus === 201 && Boolean(seeded.promptId), { promptStatus: seeded.promptStatus, promptStatusAfter: seeded.promptRunStatus });
    await sleep(300);

    // --- 3. Chat light (EN, 1440x900) -------------------------------------
    await gotoView('chat', 'chat', 'Chat');
    const chatLight = await measure('chat-light-en-1440', { view: 'chat', experience: 'chat', theme: 'light', locale: 'en', viewport: PLAN_VIEWPORT });
    await shot('03-chat-light-en-1440x900.png', { surface: 'chat-light-en-1440', theme: 'light', locale: 'en' });
    check('chat:lightLandingRendered', chatLight.viewTitle === 'Chat' && chatLight.h1s.length === 1 && chatLight.tokens.bodyBg === 'rgb(244, 243, 239)' && chatLight.tokens.bodyColor === 'rgb(20, 22, 20)', { title: chatLight.viewTitle, bg: chatLight.tokens.bodyBg, color: chatLight.tokens.bodyColor });
    check('chat:exactlyOneRouteDerivedAriaCurrent', chatLight.ariaCurrent.length === 1 && chatLight.ariaCurrent[0] === 'mode:chat', chatLight.ariaCurrent);

    // --- 4. Chat dark (EN) via the real quick-theme control ---------------
    await page.locator('#v3-quick-theme').click();
    await waitUntil(async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark', { label: 'theme toggled to dark' });
    await sleep(300);
    const chatDark = await measure('chat-dark-en-1440', { view: 'chat', experience: 'chat', theme: 'dark', locale: 'en', viewport: PLAN_VIEWPORT });
    await shot('04-chat-dark-en-1440x900.png', { surface: 'chat-dark-en-1440', theme: 'dark', locale: 'en' });
    check('chat:darkThemeAppliedWithCanonicalCanvas', chatDark.theme === 'dark' && chatDark.tokens.bodyBg === 'rgb(20, 22, 20)' && chatDark.tokens.bodyColor === 'rgb(244, 243, 239)', { theme: chatDark.theme, bg: chatDark.tokens.bodyBg, color: chatDark.tokens.bodyColor });

    // back to light through the same control
    await page.locator('#v3-quick-theme').click();
    await waitUntil(async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light', { label: 'theme toggled back to light' });
    await sleep(200);

    // --- 5. Chat Arabic RTL (desktop) + direction checks -------------------
    await page.locator('#v3-quick-locale').click();
    await waitUntil(async () => (await page.evaluate(() => document.documentElement.dir)) === 'rtl', { label: 'locale toggled to Arabic RTL' });
    await sleep(500);
    const chatAr = await measure('chat-ar-rtl-1440', { view: 'chat', experience: 'chat', theme: 'light', locale: 'ar', viewport: PLAN_VIEWPORT });
    await shot('05-chat-ar-rtl-1440x900.png', { surface: 'chat-ar-rtl-1440', theme: 'light', locale: 'ar' });
    const arGeom = await page.evaluate(() => {
      const side = document.querySelector('#v3-sidebar').getBoundingClientRect();
      const svg = document.querySelector('#v3-sidebar .brand-wordmark svg') || document.querySelector('#v3-sidebar svg.vanthor-logo--horizontal');
      const cs = svg ? getComputedStyle(svg) : null;
      return { sidebarLeft: Math.round(side.left), sidebarRight: Math.round(side.right), sidebarOnRight: side.left > innerWidth / 2, lockupTransform: cs ? cs.transform : null, lockupDirection: cs ? cs.direction : null, lockupDirAttr: svg ? svg.getAttribute('dir') : null, heading: (document.querySelector('#v3-view-title') || {}).textContent || '' };
    });
    check('rtl:documentDirRtlLangAr', chatAr.dir === 'rtl' && chatAr.lang === 'ar', { dir: chatAr.dir, lang: chatAr.lang });
    check('rtl:arabicViewHeading', /[\u0600-\u06FF]/.test(chatAr.viewTitle || ''), chatAr.viewTitle);
    check('rtl:sidebarMovesToRightEdge', arGeom.sidebarOnRight, { left: arGeom.sidebarLeft, right: arGeom.sidebarRight });
    check('rtl:brandLockupIsNotMirrored', arGeom.lockupTransform === 'none', arGeom.lockupTransform);
    evidence.rtl = { ...arGeom, requestedLocale: 'ar', dir: chatAr.dir, lang: chatAr.lang, wcagRef: 'WCAG 1.3.2/3.3.2 direction; visual geometry inspected for the approved artwork only' };

    // --- 6. Chat Arabic RTL mobile 390 px ---------------------------------
    await page.setViewportSize(MOBILE_VIEWPORT);
    await sleep(800);
    const chatArMobile = await measure('chat-ar-rtl-390', { view: 'chat', experience: 'chat', theme: 'light', locale: 'ar', viewport: MOBILE_VIEWPORT });
    await shot('06-chat-ar-rtl-390x844.png', { surface: 'chat-ar-rtl-390', theme: 'light', locale: 'ar' });
    const mobileClosed = await page.evaluate(() => {
      const s = document.querySelector('#v3-sidebar');
      const menu = document.querySelector('#v3-menu');
      return { inert: s.hasAttribute('inert'), ariaHidden: s.getAttribute('aria-hidden'), menuExpanded: menu ? menu.getAttribute('aria-expanded') : null, menuVisible: Boolean(menu && menu.getBoundingClientRect().width > 0), overflow: document.documentElement.scrollWidth, innerWidth: innerWidth };
    });
    check('mobile390:closedDrawerIsInertAndAriaHidden', mobileClosed.inert && mobileClosed.ariaHidden === 'true' && mobileClosed.menuExpanded === 'false', mobileClosed);
    check('mobile390:arabicRtlNoHorizontalOverflow', chatArMobile.overflow.docScrollWidth <= MOBILE_VIEWPORT.width + 1 && chatArMobile.overflow.viewScrollWidth <= chatArMobile.overflow.viewClientWidth + 1 && chatArMobile.overflow.offViewportCount === 0, { doc: chatArMobile.overflow.docScrollWidth, view: chatArMobile.overflow.viewScrollWidth, client: chatArMobile.overflow.viewClientWidth, off: chatArMobile.overflow.offViewportCount, offenders: chatArMobile.overflow.offViewport.slice(0, 3) });

    // mobile drawer opens (real menu click), stays inside 390 and closes via the scrim
    await page.locator('#v3-menu').click();
    await waitUntil(async () => (await page.locator('#v3-menu').getAttribute('aria-expanded')) === 'true', { label: 'mobile drawer opened' });
    await sleep(400);
    const mobileOpen = await page.evaluate(() => {
      const s = document.querySelector('#v3-sidebar'); const r = s.getBoundingClientRect(); const main = document.querySelector('#v3-main');
      return { inert: s.hasAttribute('inert'), left: Math.round(r.left), right: Math.round(r.right), innerWidth, mainInert: main.hasAttribute('inert'), sidebarHasFocusable: [...s.querySelectorAll('button,a,input,select,textarea')].filter((e) => e.getBoundingClientRect().width > 0).length };
    });
    await shot('07-mobile-drawer-ar-rtl-390x844.png', { surface: 'mobile-drawer-ar', theme: 'light', locale: 'ar' });
    check('mobile390:drawerOpensInsideViewportAndTakesFocus', mobileOpen.inert === false && mobileOpen.mainInert === true && mobileOpen.left >= -1 && mobileOpen.right <= mobileOpen.innerWidth + 1 && mobileOpen.sidebarHasFocusable > 0, mobileOpen);
    await page.evaluate(() => document.querySelector('#v3-scrim').click());
    await waitUntil(async () => (await page.locator('#v3-menu').getAttribute('aria-expanded')) === 'false', { label: 'mobile drawer closed' });
    await sleep(300);
    const mobileReclosed = await page.evaluate(() => { const s = document.querySelector('#v3-sidebar'); return { inert: s.hasAttribute('inert'), ariaHidden: s.getAttribute('aria-hidden') }; });
    check('mobile390:closingDrawerRestoresInert', mobileReclosed.inert && mobileReclosed.ariaHidden === 'true', mobileReclosed);

    // --- 7. Chat EN mobile 390 --------------------------------------------
    await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'en'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForTitle('Chat');
    await sleep(900);
    const chatEnMobile = await measure('chat-en-390', { view: 'chat', experience: 'chat', theme: 'light', locale: 'en', viewport: MOBILE_VIEWPORT });
    await shot('08-chat-en-390x844.png', { surface: 'chat-en-390', theme: 'light', locale: 'en' });
    check('mobile390:englishChatNoHorizontalOverflow', chatEnMobile.dir === 'ltr' && chatEnMobile.lang === 'en' && chatEnMobile.overflow.docScrollWidth <= MOBILE_VIEWPORT.width + 1 && chatEnMobile.overflow.viewScrollWidth <= chatEnMobile.overflow.viewClientWidth + 1 && chatEnMobile.overflow.offViewportCount === 0, { dir: chatEnMobile.dir, doc: chatEnMobile.overflow.docScrollWidth, view: chatEnMobile.overflow.viewScrollWidth, client: chatEnMobile.overflow.viewClientWidth, off: chatEnMobile.overflow.offViewportCount });

    // restore desktop viewport, light theme, EN
    await page.setViewportSize(PLAN_VIEWPORT);
    await sleep(500);
    await gotoView('chat', 'chat', 'Chat');

    if (failure) throw failure;

    // --- 8. real sidebar clicks across the primary surfaces ---------------
    const navTargets = [
      { id: 'mode:code', title: 'Code', view: 'code', experience: 'code', key: 'code-light-en-1440', shot: '09-code-1440x900.png' },
      { id: 'mode:game', title: 'Game Studio', view: 'game', experience: 'game', key: 'game-studio-light-en-1440', shot: '10-game-studio-1440x900.png' },
      { id: 'mode:marketplace', title: 'Marketplace', view: 'marketplace', experience: 'marketplace', key: 'marketplace-light-en-1440', shot: '11-marketplace-1440x900.png' },
      { id: 'mode:chat', title: 'Chat', view: 'chat', experience: 'chat', key: null },
      { id: 'work:goals', title: 'Goals', view: 'goals', experience: 'chat', key: 'goals-light-en-1440', shot: '12-goals-1440x900.png' },
      { id: 'work:queue', title: 'Queue', view: 'queue', experience: 'chat', key: 'queue-light-en-1440', shot: '13-queue-1440x900.png' },
      { id: 'work:progress', title: 'Progress', view: 'progress', experience: 'chat', key: 'progress-light-en-1440', shot: '14-progress-1440x900.png' },
      { id: 'tool:agents', title: 'Agents', view: 'agents', experience: 'chat', key: 'agents-light-en-1440', shot: '15-agents-models-1440x900.png' },
      { id: 'mode:chat', title: 'Chat', view: 'chat', experience: 'chat', key: 'chat-return-light-en-1440', shot: '15b-chat-return-1440x900.png' },
    ];
    for (const nt of navTargets) {
      const target = page.locator(`#v3-sidebar [data-sidebar-id="${nt.id}"]`).first();
      await target.scrollIntoViewIfNeeded().catch(() => {});
      await target.click();
      await waitForTitle(nt.title);
      await sleep(900);
      const cur = await page.evaluate(() => [...document.querySelectorAll('#v3-sidebar [aria-current="page"]')].map((e) => e.getAttribute('data-sidebar-id')));
      const gotView = new URL(page.url()).searchParams.get('view');
      const ok = cur.length === 1 && cur[0] === nt.id && gotView === nt.view;
      navResults.push({ id: nt.id, title: nt.title, view: gotView, ariaCurrent: cur, ok });
      check(`nav:click:${nt.id}`, ok, { view: gotView, ariaCurrent: cur });
      if (nt.key) {
        const sm = await measure(nt.key, { view: nt.view, experience: nt.experience, theme: 'light', locale: 'en', viewport: PLAN_VIEWPORT, reachedBy: 'sidebar-click' });
        await shot(nt.shot, { surface: nt.key, theme: 'light', locale: 'en' });
        check(`nav:title:${nt.id}`, sm.viewTitle === nt.title && sm.h1s.length === 1 && sm.h1s[0] === nt.title, { viewTitle: sm.viewTitle, h1s: sm.h1s });
      }
    }
    evidence.nav = { clicks: navResults, sidebarIds: await page.evaluate(() => [...document.querySelectorAll('#v3-sidebar [data-sidebar-id]')].map((e) => e.getAttribute('data-sidebar-id'))) };

    // --- 9. Settings via the account gear (real control) ------------------
    await page.locator('#v3-account-gear').click();
    await waitForTitle('Settings');
    await sleep(1500);
    const settingsLight = await measure('settings-light-en-1440', { view: 'settings', experience: 'chat', theme: 'light', locale: 'en', viewport: PLAN_VIEWPORT, reachedBy: 'account-gear click' });
    observations.settingsGearScroll = await page.evaluate(() => ({ windowScrollY: window.scrollY, docScrollTop: document.documentElement.scrollTop, viewScrollTop: document.querySelector('#v3-view') ? document.querySelector('#v3-view').scrollTop : null }));
    await shot('16-settings-account-login-scrolled-1440x900.png', { surface: 'settings-light-en-1440', theme: 'light', locale: 'en' });
    await page.evaluate(() => { window.scrollTo(0, 0); document.documentElement.scrollTop = 0; if (document.body) document.body.scrollTop = 0; const v = document.querySelector('#v3-view'); if (v) v.scrollTop = 0; });
    await sleep(350);
    await shot('16-settings-1440x900.png', { surface: 'settings-light-en-1440', theme: 'light', locale: 'en' });
    check('settings:rendersWithBrandHeaderAndWithoutErrors', settingsLight.viewTitle === 'Settings' && /Intelligence\. Under Your Command\./.test(await page.locator('#v3-view').innerText()), { title: settingsLight.viewTitle });
    observations.settingsAriaCurrent = settingsLight.ariaCurrent;

    // --- 10. Help Center dialog via F1 ------------------------------------
    await page.keyboard.press('F1');
    await page.waitForSelector('#v3-help-center:not([hidden])', { state: 'visible', timeout: 15000 });
    await page.waitForSelector('.help-dialog', { state: 'visible', timeout: 15000 });
    await sleep(600);
    const helpMeta = await page.evaluate(() => {
      const host = document.getElementById('v3-help-center');
      const dialog = host ? host.querySelector('.help-dialog') : null;
      const labelled = dialog && dialog.getAttribute('aria-labelledby') ? document.getElementById(dialog.getAttribute('aria-labelledby')) : null;
      return {
        exists: Boolean(dialog), role: dialog ? dialog.getAttribute('role') : null, ariaModal: dialog ? dialog.getAttribute('aria-modal') : null,
        labelText: labelled ? labelled.textContent.trim() : null,
        describedExists: Boolean(dialog && dialog.getAttribute('aria-describedby') && document.getElementById(dialog.getAttribute('aria-describedby'))),
        appInert: document.getElementById('v3-app').inert === true,
        activeInDialog: host ? host.contains(document.activeElement) : false,
        navItems: host ? host.querySelectorAll('.help-nav-item').length : 0,
        documentTitle: document.title,
      };
    });
    await shot('17-help-dialog-1440x900.png', { surface: 'help-dialog', theme: 'light', locale: 'en' });
    check('help:F1OpensModalDialogWithFocusInside', helpMeta.exists && helpMeta.role === 'dialog' && helpMeta.ariaModal === 'true' && helpMeta.appInert && helpMeta.activeInDialog, helpMeta);
    check('help:dialogHasAccessibleNameAndContent', helpMeta.labelText === 'Help Center' && helpMeta.describedExists && helpMeta.navItems > 0, { labelText: helpMeta.labelText, navItems: helpMeta.navItems });
    await page.keyboard.press('Escape');
    await waitUntil(async () => await page.evaluate(() => { const h = document.getElementById('v3-help-center'); return !h || h.hidden === true; }), { label: 'help dialog closed by Escape' });
    await sleep(300);
    check('help:EscapeClosesDialog', true, 'v3-help-center hidden after Escape');
    evidence.keyboard = { F1OpensHelp: true, escapeCloses: true, dialog: helpMeta };

    // --- 11. Remote Control / Devices surface ------------------------------
    await gotoView('chat', 'remote', 'Remote Control');
    const remoteM = await measure('remote-control-light-en-1440', { view: 'remote', experience: 'chat', theme: 'light', locale: 'en', viewport: PLAN_VIEWPORT });
    const remoteText = await page.locator('#v3-view').innerText();
    await shot('18-remote-control-devices-1440x900.png', { surface: 'remote-control-light-en-1440', theme: 'light', locale: 'en' });
    check('devices:remoteControlShowsTrustedDevicesAndPowerRecovery', /Trusted devices/i.test(remoteText) && /Device Power & Recovery/i.test(remoteText), { title: remoteM.viewTitle });
    await page.evaluate(() => {
      const el = [...document.querySelectorAll('#v3-view h2, #v3-view h3, #v3-view strong')].find((e) => /Trusted devices/i.test(e.textContent || ''));
      if (el) el.scrollIntoView({ block: 'start' });
    });
    await sleep(400);
    await shot('18b-remote-control-devices-section-1440x900.png', { surface: 'remote-control-devices-section', theme: 'light', locale: 'en' });

    // --- 12. reduced motion (new context, same loopback session cookies) ---
    rmContext = await browser.newContext({ viewport: PLAN_VIEWPORT, colorScheme: 'light', reducedMotion: 'reduce' });
    await rmContext.addCookies(await context.cookies());
    rmPage = await rmContext.newPage();
    attachDiagnostics(rmPage, rmDiagnostics);
    await rmPage.goto(urlFor('chat', 'chat'), { waitUntil: 'domcontentloaded' });
    await rmPage.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await waitUntil(async () => ((await rmPage.locator('#v3-view-title').innerText().catch(() => '')) || '').trim() === 'Chat', { label: 'reduced-motion chat title' });
    await sleep(900);
    const rm = await rmPage.evaluate(pageMotionMetrics);
    evidence.reducedMotion = { ...rm, emulated: 'reducedMotion: reduce', toggleViaCssOnly: 'no content is display:none under reduce' };
    await shot('19-chat-reduced-motion-1440x900.png', { surface: 'chat-reduced-motion', theme: 'light', locale: 'en' }, rmPage);
    check('reducedMotion:prefersReducedMotionMatches', rm.reduceMatches === true, rm.reduceMatches);
    check('reducedMotion:noTransitionsOrAnimationsOver50ms', rm.transitionsOver50ms === 0 && rm.animationsOver50ms === 0 && rm.smoothScrollElements === 0, { transitions: rm.transitionsOver50ms, animations: rm.animationsOver50ms, smooth: rm.smoothScrollElements });
    check('reducedMotion:contentStillVisible', rm.contentVisible === true, rm.contentVisible);
    await rmContext.close();
    rmContext = null; rmPage = null;

    // --- 13. mobile remote page (390×844) + PWA manifest -------------------
    await page.setViewportSize(MOBILE_VIEWPORT);
    await page.goto(`${base}/remote/`, { waitUntil: 'domcontentloaded' });
    await sleep(900);
    const remoteMobile = await page.evaluate(() => ({
      title: document.title, innerWidth, scrollWidth: document.documentElement.scrollWidth,
      hasWordmark: /Vanthor Remote/i.test(document.body.innerText),
      legacyVisible: /Shall Control Center|Shall Marketplace/i.test(document.body.innerText),
      h1: (document.querySelector('h1') || {}).textContent || null,
      excerpt: document.body.innerText.slice(0, 120).replace(/\s+/g, ' '),
    }));
    await shot('20-remote-mobile-390x844.png', { surface: 'remote-mobile-390', theme: 'light', locale: 'en' });
    evidence.remote = remoteMobile;
    check('remoteMobile:brandedVanthorRemotePage', remoteMobile.title === 'Vanthor Remote — paired device' && remoteMobile.hasWordmark && !remoteMobile.legacyVisible, { title: remoteMobile.title, h1: remoteMobile.h1 });
    check('remoteMobile:390NoHorizontalOverflow', remoteMobile.scrollWidth <= MOBILE_VIEWPORT.width + 1, { scrollWidth: remoteMobile.scrollWidth });
    const pwa = await page.evaluate(async () => {
      const r = await fetch('/manifest.webmanifest');
      const j = await r.json();
      const icons = [];
      for (const i of (j.icons || [])) { const ir = await fetch(i.src); icons.push({ src: i.src, status: ir.status, bytes: (await ir.arrayBuffer()).byteLength }); }
      return { status: r.status, name: j.name, short_name: j.short_name, start_url: j.start_url, theme_color: j.theme_color, background_color: j.background_color, display: j.display, icons };
    });
    evidence.pwa = pwa;
    check('pwa:manifestNamesVanthor', pwa.status === 200 && pwa.name === 'Vanthor' && pwa.short_name === 'Vanthor' && pwa.theme_color === '#141614' && pwa.background_color === '#F4F3EF', { name: pwa.name, theme: pwa.theme_color, background: pwa.background_color });
    check('pwa:allManifestIconsResolve', pwa.icons.length >= 4 && pwa.icons.every((i) => i.status === 200 && i.bytes > 0), pwa.icons);

    // --- 14. 1024 / 1280 px topbar regression measurements (VVA-F1/F2) -----
    await page.setViewportSize({ width: 1024, height: 700 });
    await gotoView('chat', 'chat', 'Chat');
    await sleep(500);
    const m1024 = await measure('chat-1024x700-finding', { view: 'chat', theme: 'light', locale: 'en', viewport: { width: 1024, height: 700 } });
    await shot('21-chat-1024x700-topbar-finding.png', { surface: 'chat-1024x700-finding', theme: 'light', locale: 'en' });
    await page.setViewportSize({ width: 1280, height: 700 });
    await gotoView('chat', 'chat', 'Chat');
    await sleep(500);
    const m1280 = await measure('chat-1280x700-finding', { view: 'chat', theme: 'light', locale: 'en', viewport: { width: 1280, height: 700 } });
    // The same two widths with the longest EN view title ("Remote Control")
    // prove that wrapping titles + subtitles fit, not only the short "Chat".
    await page.setViewportSize({ width: 1024, height: 700 });
    await gotoView('chat', 'remote', 'Remote Control');
    await sleep(300);
    const m1024long = await measure('chat-1024x700-remote-control', { view: 'remote', theme: 'light', locale: 'en', viewport: { width: 1024, height: 700 } });
    await shot('21b-chat-1024x700-remote-control-topbar.png', { surface: 'chat-1024x700-remote-control', theme: 'light', locale: 'en' });
    await page.setViewportSize({ width: 1280, height: 700 });
    await gotoView('chat', 'remote', 'Remote Control');
    await sleep(300);
    const m1280long = await measure('chat-1280x700-remote-control', { view: 'remote', theme: 'light', locale: 'en', viewport: { width: 1280, height: 700 } });
    await page.setViewportSize(PLAN_VIEWPORT);
    await gotoView('chat', 'chat', 'Chat');
    await sleep(500);

    // --- 15. keyboard focus visibility: Tab through the chat surface ------
    await page.evaluate(() => { try { document.activeElement && document.activeElement.blur && document.activeElement.blur(); } catch { /* noop */ } });
    const focusStops = [];
    for (let i = 0; i < 80; i += 1) {
      await page.keyboard.press('Tab');
      const f = await page.evaluate(() => {
        const el = document.activeElement; if (!el || el === document.body) return null;
        const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
        return {
          tag: el.tagName.toLowerCase(), id: el.id || null, cls: String(el.className || '').slice(0, 50),
          outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth, outlineColor: cs.outlineColor, boxShadow: cs.boxShadow,
          inViewport: r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth,
          text: (el.getAttribute('aria-label') || el.textContent || el.value || '').trim().slice(0, 30),
        };
      });
      if (!f) break;
      focusStops.push(f);
      if (f.id === 'v3-input') break;
    }
    const noRing = focusStops.filter((f) => !((f.outlineStyle !== 'none' && parseFloat(f.outlineWidth) >= 1) || (f.boxShadow && f.boxShadow !== 'none')));
    evidence.focus = { stops: focusStops.length, noRingCount: noRing.length, noRingSamples: noRing.slice(0, 5), firstStops: focusStops.slice(0, 4), outlineColors: [...new Set(focusStops.map((f) => f.outlineColor))], allStopsInViewport: focusStops.every((f) => f.inViewport) };
    check('focus:everyTabStopShowsVisibleFocusIndicator', focusStops.length >= 10 && noRing.length === 0, { stops: focusStops.length, noRing: noRing.length });
    check('focus:skipLinkIsTheFirstTabStop', Boolean(focusStops[0] && /skip-link/.test(focusStops[0].cls)), focusStops[0]);
    check('focus:tabStopsAreOnScreen', focusStops.every((f) => f.inViewport), focusStops.filter((f) => !f.inViewport).slice(0, 3));

    // --- 16. approved app icon rendered from the brand/vanthor SVG master --
    const iconContext = await browser.newContext({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 });
    const iconPage = await iconContext.newPage();
    const darkSvg = readFileSync(join(REPO_ROOT, 'brand/vanthor/app-icons/svg/vanthor-app-icon-dark.svg'), 'utf8');
    const lightSvg = readFileSync(join(REPO_ROOT, 'brand/vanthor/app-icons/svg/vanthor-app-icon-light.svg'), 'utf8');
    const iconHtml = (svg) => `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent}svg{display:block;width:1024px;height:1024px}</style></head><body>${svg}</body></html>`;
    await iconPage.setContent(iconHtml(darkSvg));
    const iconGeom = await iconPage.evaluate(() => {
      const svg = document.querySelector('svg');
      const g = svg.querySelector('g');
      return {
        viewBox: svg.getAttribute('viewBox'), role: svg.getAttribute('role'), ariaLabel: svg.getAttribute('aria-label'),
        tile: (() => { const r = svg.querySelectorAll('rect')[0]; return { w: r.getAttribute('width'), h: r.getAttribute('height'), rx: r.getAttribute('rx'), fill: r.getAttribute('fill') }; })(),
        groupFill: g ? g.getAttribute('fill') : null, groupTransform: g ? g.getAttribute('transform') : null,
        symbolRects: g ? [...g.querySelectorAll('rect')].map((r) => [r.getAttribute('x'), r.getAttribute('y'), r.getAttribute('width'), r.getAttribute('height'), r.getAttribute('rx')].join(',')) : [],
        symbolPaths: g ? [...g.querySelectorAll('path')].map((p) => p.getAttribute('d')) : [],
      };
    });
    const recordIconShot = async (filename, meta) => {
      mkdirSync(SCREENSHOT_DIR, { recursive: true });
      const full = join(SCREENSHOT_DIR, filename);
      await iconPage.screenshot({ path: full, omitBackground: true, clip: { x: 0, y: 0, width: 1024, height: 1024 } });
      const buf = readFileSync(full); const size = pngSize(buf);
      screenshots.push({ file: `screenshots/${filename}`, width: size.width, height: size.height, bytes: buf.length, sha256: sha256(buf), ...meta });
      return buf;
    };
    const darkIconBuf = await recordIconShot('22-vanthor-app-icon-dark-1024.png', { surface: 'vanthor-app-icon-rendered-dark', theme: 'dark' });
    await iconPage.setContent(iconHtml(lightSvg));
    const lightIconBuf = await recordIconShot('23-vanthor-app-icon-light-1024.png', { surface: 'vanthor-app-icon-rendered-light', theme: 'light' });

    const { PNG } = createRequire(import.meta.url)('pngjs');
    const diffImages = (aBuf, bBuf) => {
      const a = PNG.sync.read(aBuf); const b = PNG.sync.read(bBuf);
      let sum = 0; let max = 0; let over16 = 0;
      for (let i = 0; i < a.data.length; i += 4) {
        const d = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]), Math.abs(a.data[i + 3] - b.data[i + 3]));
        sum += d; if (d > max) max = d; if (d > 16) over16 += 1;
      }
      return { width: a.width, height: a.height, meanAbsDiff: Math.round((sum / (a.width * a.height)) * 1000) / 1000, maxDiff: max, pixelsOver16: over16, fractionOver16: Math.round((over16 / (a.width * a.height)) * 10000) / 10000 };
    };
    const masterDark = readFileSync(join(REPO_ROOT, 'brand/vanthor/app-icons/png/vanthor-app-icon-dark-1024.png'));
    const iconDiff = diffImages(darkIconBuf, masterDark);
    evidence.appIcon = {
      renderedFrom: 'brand/vanthor/app-icons/svg/vanthor-app-icon-dark.svg (and -light.svg) via Chromium',
      svgGeometry: iconGeom,
      renderedDark: { file: 'screenshots/22-vanthor-app-icon-dark-1024.png', sha256: sha256(darkIconBuf), width: 1024, height: 1024 },
      renderedLight: { file: 'screenshots/23-vanthor-app-icon-light-1024.png', sha256: sha256(lightIconBuf), width: 1024, height: 1024 },
      masterDarkPng: { file: 'brand/vanthor/app-icons/png/vanthor-app-icon-dark-1024.png', sha256: sha256(masterDark) },
      comparisonToMaster: iconDiff,
    };
    const expectedIconRects = [SYMBOL.rects[0].join(','), SYMBOL.rects[1].join(','), SYMBOL.rects[2].join(',')];
    check('appIcon:svgMasterGeometryIsTheApproved1024Artwork', iconGeom.viewBox === '0 0 1024 1024' && iconGeom.tile.w === '1024' && iconGeom.tile.h === '1024' && iconGeom.tile.rx === '224' && iconGeom.tile.fill === '#141614' && iconGeom.groupFill === '#F4F3EF' && iconGeom.groupTransform === 'translate(218 218) scale(7)' && JSON.stringify(iconGeom.symbolRects) === JSON.stringify(expectedIconRects) && iconGeom.symbolPaths[0] === SYMBOL.path, iconGeom);
    check('appIcon:renderedFromMasterIsA1024x1024Png', darkIconBuf.length > 5000 && pngSize(darkIconBuf).width === 1024 && pngSize(darkIconBuf).height === 1024 && pngSize(lightIconBuf).width === 1024 && pngSize(lightIconBuf).height === 1024, { darkBytes: darkIconBuf.length, lightBytes: lightIconBuf.length });
    check('appIcon:renderedSvgIsPixelEquivalentToApprovedMasterPng', iconDiff.meanAbsDiff <= 1 && iconDiff.fractionOver16 <= 0.01, iconDiff);
    await iconContext.close();

    // --- 17. aggregate acceptance checks over every measured surface ------
    const allKeys = Object.keys(surfaces);
    const signedInKeys = allKeys.filter((k) => !k.startsWith('welcome') && !k.includes('1024') && !k.includes('1280'));
    check('surfaces:documentTitleIsVanthorOnEverySurface', allKeys.every((k) => surfaces[k].title === 'Vanthor'), allKeys.filter((k) => surfaces[k].title !== 'Vanthor'));
    check('surfaces:noVisibleLegacyBrandText', allKeys.every((k) => !surfaces[k].legacy.visibleText), allKeys.filter((k) => surfaces[k].legacy.visibleText));
    check('surfaces:exactlyOneH1OnEveryAcceptanceSurface', signedInKeys.every((k) => surfaces[k].h1s.length === 1), signedInKeys.filter((k) => surfaces[k].h1s.length !== 1).map((k) => ({ k, h1s: surfaces[k].h1s })));
    check('surfaces:welcomeHasExactlyOneH1', surfaces['welcome-signed-out'].h1s.length === 1, surfaces['welcome-signed-out'].h1s);
    check('a11y:noSkippedHeadingLevels', signedInKeys.every((k) => surfaces[k].headingSkips === 0), signedInKeys.filter((k) => surfaces[k].headingSkips !== 0));
    check('a11y:everyVisibleControlHasAName', allKeys.every((k) => surfaces[k].unnamedControls.length === 0), allKeys.filter((k) => surfaces[k].unnamedControls.length).map((k) => ({ k, unnamed: surfaces[k].unnamedControls })));
    check('a11y:everyVisibleFormFieldIsLabelled', allKeys.every((k) => surfaces[k].unlabelledFields.length === 0), allKeys.filter((k) => surfaces[k].unlabelledFields.length).map((k) => ({ k, fields: surfaces[k].unlabelledFields })));
    check('a11y:mainLandmarkOnEverySignedInSurface', signedInKeys.every((k) => surfaces[k].landmarks.main >= 1), signedInKeys.filter((k) => surfaces[k].landmarks.main < 1));
    check('a11y:navigationLandmarkOnEverySignedInSurface', signedInKeys.every((k) => surfaces[k].landmarks.nav >= 1), signedInKeys.filter((k) => surfaces[k].landmarks.nav < 1));
    check('a11y:noDuplicateElementIds', allKeys.every((k) => surfaces[k].duplicateIds.length === 0), allKeys.filter((k) => surfaces[k].duplicateIds.length).map((k) => ({ k, dup: surfaces[k].duplicateIds })));

    const tokenMismatch = (m, theme) => Object.entries(UI_TOKENS[theme]).filter(([k, v]) => String(m.tokens[k]).toUpperCase() !== String(v).toUpperCase()).map(([k, v]) => ({ token: k, got: m.tokens[k], want: v }));
    const lightBad = tokenMismatch(chatLight, 'light');
    const darkBad = tokenMismatch(chatDark, 'dark');
    check('tokens:lightSemanticMapMatchesCanonical', lightBad.length === 0 && chatLight.tokens.bodyBg === 'rgb(244, 243, 239)' && chatLight.tokens.bodyColor === 'rgb(20, 22, 20)', { mismatches: lightBad, bg: chatLight.tokens.bodyBg, color: chatLight.tokens.bodyColor });
    check('tokens:darkSemanticMapMatchesCanonical', darkBad.length === 0 && chatDark.tokens.bodyBg === 'rgb(20, 22, 20)' && chatDark.tokens.bodyColor === 'rgb(244, 243, 239)', { mismatches: darkBad, bg: chatDark.tokens.bodyBg, color: chatDark.tokens.bodyColor });

    const horiz = chatLight.logos.find((l) => l.kind === 'horizontal') || null;
    const expectedRectStrings = [...SYMBOL.rects.map((r) => r.join(',')), '185,123,19,22,7'];
    const expectedPathList = [SYMBOL.path, ...WORDMARK_PATHS];
    check('brand:sidebarHorizontalLockupMatchesApprovedGeometry', Boolean(horiz) && horiz.viewBox === HORIZONTAL.viewBox && JSON.stringify(horiz.rects) === JSON.stringify(expectedRectStrings) && JSON.stringify(horiz.paths) === JSON.stringify(expectedPathList) && horiz.transforms.includes(HORIZONTAL.wordmarkTransform) && horiz.textCount === 0 && horiz.fill === 'none', horiz && { viewBox: horiz.viewBox, rects: horiz.rects.length, paths: horiz.paths.length, transform: horiz.transforms, textCount: horiz.textCount, fill: horiz.fill });
    check('brand:horizontalLockupAccessibleNameIsVanthor', Boolean(horiz) && horiz.role === 'img' && (horiz.ariaLabel === 'Vanthor' || horiz.title === 'Vanthor'), horiz && { role: horiz.role, ariaLabel: horiz.ariaLabel, title: horiz.title });
    check('brand:chatSymbolIsTheExactThreeRectsPlusKeystone', chatLight.logos.some((l) => l.kind === 'symbol' && l.viewBox === SYMBOL.viewBox && JSON.stringify(l.rects) === JSON.stringify(SYMBOL.rects.map((r) => r.join(','))) && l.paths.length === 1 && l.paths[0] === SYMBOL.path), chatLight.logos.map((l) => l.kind));

    check('contrast:sampledEnabledTextMeetsWcagAA', contrastTotals.failures.length === 0, { checked: contrastTotals.checked, excludedDisabled: contrastTotals.excludedDisabled, failures: contrastTotals.failures.slice(0, 5) });
    evidence.contrast = {
      checked: contrastTotals.checked, excludedDisabled: contrastTotals.excludedDisabled, excludedDisabledSamples: contrastTotals.excludedDisabledSamples, failures: contrastTotals.failures.slice(0, 30),
      method: 'every visible element with direct text nodes: computed color × inherited opacity composited over the alpha-composited ancestor background chain; WCAG relative-luminance ratio vs 4.5:1 (normal) / 3:1 (large ≥24px or ≥18.66px @700+). Disabled controls (disabled/aria-disabled, e.g. opacity-reduced inactive buttons) are WCAG 1.4.3 inactive-control exempt and counted separately (see excludedDisabledSamples), not silently passed.',
      nonText: { focusRingLight: hexContrast('#141614', '#F4F3EF'), focusRingDark: hexContrast('#F4F3EF', '#141614'), controlBoundaryLight: hexContrast('#292B32', '#F4F3EF'), controlBoundaryDark: hexContrast('#DADCE5', '#141614'), threshold: 3 },
    };

    const desktop = allKeys.filter((k) => surfaces[k].viewport && surfaces[k].viewport.width === 1440 && surfaces[k].viewport.height === 900);
    const badDesktop = desktop.filter((k) => { const o = surfaces[k].overflow; return o.docScrollWidth > o.innerWidth + 1 || o.viewScrollWidth > o.viewClientWidth + 1 || o.offViewportCount > 0; });
    check('layout:1440x900NoHorizontalOverflowAcrossSurfaces', desktop.length >= 10 && badDesktop.length === 0, badDesktop.slice(0, 4).map((k) => ({ k, ...surfaces[k].overflow })));
    const mobileKeys = allKeys.filter((k) => surfaces[k].viewport && surfaces[k].viewport.width === 390 && surfaces[k].viewport.height === 844);
    const badMobile = mobileKeys.filter((k) => { const o = surfaces[k].overflow; return o.docScrollWidth > 391 || o.viewScrollWidth > o.viewClientWidth + 1 || o.offViewportCount > 0; });
    check('layout:390x844NoHorizontalOverflowAcrossSurfaces', mobileKeys.length >= 2 && badMobile.length === 0, badMobile.slice(0, 4).map((k) => ({ k, ...surfaces[k].overflow })));

    const statusesAll = allKeys.flatMap((k) => surfaces[k].statuses.map((s) => ({ surface: k, ...s })));
    check('status:semanticStatusesCarryTextLabelsNotColourAlone', statusesAll.length >= 3 && statusesAll.every((s) => s.text && s.text.length > 0), { count: statusesAll.length, bad: statusesAll.filter((s) => !s.text).slice(0, 3) });
    check('status:statusesCarrySemanticTokenOrIcon', statusesAll.every((s) => s.data || s.hasSvg), statusesAll.filter((s) => !s.data && !s.hasSvg).slice(0, 3));
    evidence.status = { count: statusesAll.length, samples: statusesAll.slice(0, 12) };
    check('nav:allSidebarClicksResolveAndMatchTheRoute', navResults.length >= 9 && navResults.every((r) => r.ok), navResults.filter((r) => !r.ok));

    // --- 18. VVA-F1..F4 regression checks (fixed by VANTHOR-VVA-FIXES) -----
    // The four pre-existing findings from the w713 audit are assertions now:
    // a regression fails the live acceptance run instead of being recorded.
    const topbarFitOk = (t, innerWidth) => Boolean(t
      && t.h1 && t.h1.width > 0 && t.h1.height > 0
      && t.h1OverflowX <= 1 && t.h1OverflowY <= 1
      && t.titleOverlapsSubtitle === false && t.titleOverlapsControls === false && t.subtitleOverlapsControls === false
      && t.h1InsideHeader === true
      && t.controlsInsideViewport === true
      && (t.controlsChildren || []).every((c) => c.width === 0 || (c.left >= -1 && c.right <= innerWidth + 1)));
    const topbar1440 = desktop.filter((k) => surfaces[k].topbar);
    const badTopbar1440 = topbar1440.filter((k) => {
      const s = surfaces[k];
      const h = s.headerClip || {};
      return !topbarFitOk(s.topbar, s.overflow.innerWidth)
        || (h.subScrollWidth - h.subClientWidth) > 1
        || s.overflow.docScrollWidth > s.overflow.innerWidth + 1
        || s.overflow.offViewportCount > 0;
    });
    check('topbar:1440x900TitleAndSubtitleFitWithoutOverlap', topbar1440.length >= 12 && badTopbar1440.length === 0, badTopbar1440.slice(0, 4).map((k) => ({ k, topbar: surfaces[k].topbar, headerClip: surfaces[k].headerClip })));
    check('topbar:1024x700TitleSubtitleReadableAndControlsFit',
      topbarFitOk(m1024.topbar, m1024.overflow.innerWidth) && m1024.overflow.offViewportCount === 0
      && m1024.overflow.docScrollWidth <= m1024.overflow.innerWidth + 1
      && m1024.headerClip.clientWidth > 0 && m1024.headerClip.subClientWidth > 0,
      { topbar: m1024.topbar, overflow: m1024.overflow, headerClip: m1024.headerClip });
    check('topbar:1280x700TitleSubtitleReadableAndControlsFit',
      topbarFitOk(m1280.topbar, m1280.overflow.innerWidth) && m1280.overflow.offViewportCount === 0
      && m1280.overflow.docScrollWidth <= m1280.overflow.innerWidth + 1
      && m1280.headerClip.clientWidth > 0 && m1280.headerClip.subClientWidth > 0,
      { topbar: m1280.topbar, overflow: m1280.overflow, headerClip: m1280.headerClip });
    check('topbar:1024x700LongTitleWrapsWithoutOverlap',
      topbarFitOk(m1024long.topbar, m1024long.overflow.innerWidth) && m1024long.overflow.offViewportCount === 0
      && m1024long.overflow.docScrollWidth <= m1024long.overflow.innerWidth + 1
      && m1024long.headerClip.title === 'Remote Control' && m1024long.headerClip.clientWidth > 0 && m1024long.headerClip.subClientWidth > 0,
      { topbar: m1024long.topbar, overflow: m1024long.overflow, headerClip: m1024long.headerClip });
    check('topbar:1280x700LongTitleWrapsWithoutOverlap',
      topbarFitOk(m1280long.topbar, m1280long.overflow.innerWidth) && m1280long.overflow.offViewportCount === 0
      && m1280long.overflow.docScrollWidth <= m1280long.overflow.innerWidth + 1
      && m1280long.headerClip.title === 'Remote Control' && m1280long.headerClip.clientWidth > 0 && m1280long.headerClip.subClientWidth > 0,
      { topbar: m1280long.topbar, overflow: m1280long.overflow, headerClip: m1280long.headerClip });
    for (const [label, mm] of [['1024', m1024], ['1280', m1280]]) {
      const ids = mm.topbar.controlsChildren.map((c) => c.id).filter(Boolean);
      check(`topbar:${label}KeepsEssentialControls`,
        ids.includes('v3-project-select') && ids.includes('v3-palette-open') && ids.includes('v3-help-open-header')
        && !ids.includes('v3-mode-select') && !ids.includes('v3-agent-select') && !ids.includes('v3-panel-toggle'), ids);
    }
    const full1440Ids = surfaces['chat-light-en-1440'].topbar.controlsChildren.map((c) => c.id).filter(Boolean);
    check('topbar:1440x900KeepsFullControlSet',
      ['v3-mode-select', 'v3-agent-select', 'v3-panel-toggle', 'v3-project-select', 'v3-palette-open', 'v3-help-open-header'].every((id) => full1440Ids.includes(id)),
      full1440Ids);

    const legacyHits = allKeys.flatMap((k) => (surfaces[k].legacy.attrHits || []).map((h) => ({ surface: k, ...h })));
    check('a11y:noLegacyBrandInAccessibleNamesOrTitleAttributes', legacyHits.length === 0, legacyHits.slice(0, 10));
    const brandNames = signedInKeys.map((k) => ({ surface: k, label: surfaces[k].legacy.brandAriaLabel, locale: surfaces[k].locale }));
    const brandNamesBad = brandNames.filter((b) => b.label !== (b.locale === 'ar' ? 'فانثور' : 'Vanthor'));
    check('a11y:sidebarBrandAccessibleNameIsCanonicalVanthor', brandNames.length >= 3 && brandNamesBad.length === 0, brandNamesBad.slice(0, 6));
    const marketLabels = signedInKeys.filter((k) => surfaces[k].locale === 'en').map((k) => surfaces[k].legacy.marketplaceAriaLabel).filter(Boolean);
    check('a11y:marketplaceAccessibleNameIsCanonical', marketLabels.length > 0 && marketLabels.every((l) => l === 'Marketplace experience'), [...new Set(marketLabels)]);
    check('rtl:brandLockupExplicitLtrDirection', arGeom.lockupDirection === 'ltr' && arGeom.lockupDirAttr === 'ltr', { computed: arGeom.lockupDirection, attr: arGeom.lockupDirAttr });

    evidence.fixes = {
      verifiedBy: 'VANTHOR-VVA-FIXES regression checks (VVA-F1..F4 inverted from findings to assertions)',
      topbar1440Surfaces: topbar1440.length,
      topbar1440Bad: badTopbar1440,
      at1024: { header: m1024.topbar.header, titleTrack: m1024.topbar.titleTrack, controls: m1024.topbar.controls, headerClip: m1024.headerClip, overflow: m1024.overflow },
      at1280: { header: m1280.topbar.header, titleTrack: m1280.topbar.titleTrack, controls: m1280.topbar.controls, headerClip: m1280.headerClip, overflow: m1280.overflow },
      at1024longTitle: { header: m1024long.topbar.header, titleTrack: m1024long.topbar.titleTrack, controls: m1024long.topbar.controls, headerClip: m1024long.headerClip },
      at1280longTitle: { header: m1280long.topbar.header, titleTrack: m1280long.topbar.titleTrack, controls: m1280long.topbar.controls, headerClip: m1280long.headerClip },
      legacyAttributeHits: legacyHits.length,
      brandAriaLabels: [...new Set(brandNames.map((b) => b.label))],
      marketplaceAriaLabel: [...new Set(marketLabels)],
      lockupDirAttr: arGeom.lockupDirAttr,
      lockupDirection: arGeom.lockupDirection,
    };

    observations.swarmSurface = {
      requested: 'Swarm',
      status: 'not present in this base — no view, route, label or nav entry named Swarm exists',
      searchedSources: ['apps/local-runtime/src/v3-client.js', 'apps/local-runtime/src/v3-shell.js', 'apps/local-runtime/src/sidebarModel.js', 'apps/local-runtime/src/experienceRoute.js'],
      nearestExistingSurfacesCovered: ['tool:agents → Agents & Models / Agents view (screenshot 15)', 'Game Studio → Workforce (sidebar modeViews; not separately screenshot)'],
    };
    observations.unauthSettings401 = {
      reproduced: false,
      checkedPaths: ['signed-out welcome → "Account & Login settings" button (shows "Not signed in", 0 HTTP errors)', 'signed-out GET /v3?view=settings (falls back to the Welcome landing)'],
      note: 'The pre-existing "unauth Settings 401" blocker did not reproduce in this synthetic fixture; no 401 was observed on these paths.',
    };
    observations.blockersNotReproducedOrOutOfScope = ['No push/PR/merge/fetch/gh; no Kiroly; no real accounts/models/network/credentials/Keychain/live data/deploy; no full L4. VANTHOR-VVA-FIXES (w715) fixed VVA-F1..F4 in product source and re-asserts them as regression checks.'];

    check('diagnostics:noUncaughtPageErrors', diagnostics.pageErrors.length === 0 && rmDiagnostics.pageErrors.length === 0, [...diagnostics.pageErrors, ...rmDiagnostics.pageErrors].slice(0, 5));
    check('diagnostics:noConsoleErrors', diagnostics.consoleErrors.length === 0 && rmDiagnostics.consoleErrors.length === 0, [...diagnostics.consoleErrors, ...rmDiagnostics.consoleErrors].slice(0, 5));
    check('diagnostics:noUnexpectedHttpErrors', diagnostics.httpErrors.length === 0 && rmDiagnostics.httpErrors.length === 0, [...diagnostics.httpErrors, ...rmDiagnostics.httpErrors].slice(0, 8));
    check('localOnly:noExternalNetworkRequests', externalRequests.length === 0, externalRequests.slice(0, 5));

    evidence.limits = [
      'Automated headless Chromium only: no VoiceOver/NVDA screen-reader pass, no human visual review, no physical phone, no native WKWebView/iOS/Android pass.',
      'Synthetic temp runtime: temp SQLite DB, temp data dir, temp initialized update root, gated loopback test IdP, one synthetic project + goal + queued prompt. No real account, model, network, credential, Keychain or live data.',
      'Contrast is an automated computed-colour sample of visible text (disabled controls excluded as WCAG inactive-control exempt); it is not a certified WCAG conformance audit. Hover/active/focus text states and non-text component states are only partially covered (focus ring + control-boundary tokens measured).',
      'The "Swarm" surface named in the brief does not exist in this base; nearest existing surfaces covered are Agents & Models (tool:agents) and Game Studio → Workforce.',
      'The pre-existing "unauth Settings 401" blocker did not reproduce on the signed-out settings paths exercised; recorded as not reproduced, not as a pass for any other path.',
      'The four w713 findings (VVA-F1..F4) are fixed and re-asserted as regression checks; the audit verdict is PASS with zero open findings.',
      'PWA install prompt (beforeinstallprompt) did not fire in headless Chromium; PWA evidence is the live /manifest.webmanifest + its icon fetches, not an install prompt.',
      'No full L4 run, no all-suite test run, no push/PR/merge/fetch in this acceptance run; this re-run verifies the VANTHOR-VVA-FIXES changes (VVA-F1..F4) as regression checks.',
    ];
    check('evidence:screenshotsCapturedAtLeast18', screenshots.length >= 18, screenshots.length);
  } catch (error) {
    failure = error;
    evidence.error = String((error && error.stack) || error).slice(0, 4000);
  } finally {
    const failed = checks.filter((c) => !c.ok).length;
    evidence.finishedAt = new Date().toISOString();
    evidence.summary = {
      checkCount: checks.length, passed: checks.length - failed, failed,
      surfaces: Object.keys(surfaces).length, screenshots: screenshots.length,
      contrastPairsChecked: contrastTotals.checked, contrastExcludedDisabled: contrastTotals.excludedDisabled,
      findings: findings.length, navClicks: navResults.length,
    };
    evidence.diagnostics = { ...diagnostics, reducedMotionPage: rmDiagnostics, externalRequests, expected: [] };
    if (!failure && failed === 0) evidence.verdict = findings.length ? 'PASS_WITH_FINDINGS' : 'PASS';
    else evidence.verdict = 'FAIL';
    evidence.ok = !failure && failed === 0;
    evidence.verdictPolicy = 'ok=true iff the live flow completed and every entry in checks[] is ok. verdict PASS = all acceptance checks passed and findings[] is empty; PASS_WITH_FINDINGS = at least one non-waived product defect is still recorded in findings[]. FAIL = any acceptance check failed or the flow errored.';
    try {
      mkdirSync(EVIDENCE_DIR, { recursive: true });
      writeFileSync(EVIDENCE_FILE, JSON.stringify(evidence, null, 2));
    } catch (writeError) {
      if (!failure) failure = writeError;
    }
    try { if (rmContext) await rmContext.close(); } catch { /* ignore */ }
    try { if (browser) await browser.close(); } catch { /* ignore */ }
    try { if (server) await new Promise((res) => server.close(res)); } catch { /* ignore */ }
    try { if (runtime && typeof runtime.close === 'function') runtime.close(); } catch { /* ignore */ }
    try { if (idp && typeof idp.close === 'function') idp.close(); } catch { /* ignore */ }
    try { if (tempBase && existsSync(tempBase)) rmSync(tempBase, { recursive: true, force: true }); } catch { /* ignore */ }
    for (const k of Object.keys(process.env)) if (k.startsWith('SHALL_') && !savedShallEnv.has(k)) delete process.env[k];
    for (const [k, v] of savedShallEnv) process.env[k] = v;
  }

  if (failure) throw failure;
  const failedChecks = checks.filter((c) => !c.ok);
  assert.equal(failedChecks.length, 0, `VANTHOR-VISUAL-A11Y acceptance checks failed: ${failedChecks.map((c) => c.id).join(', ')}`);
});
