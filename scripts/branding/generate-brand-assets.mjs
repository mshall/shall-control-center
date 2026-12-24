#!/usr/bin/env node
// VANTHOR Phase 1 canonical brand asset generator.
//
// Local-only, deterministic, offline: no network, no credentials, no npm installs.
// Geometry below is the founder-approved VANTHOR identity (verbatim values). The
// tagline is never re-typeset here: its committed outlines are read from
// brand/vanthor/tagline-outlines.json. Rasterisation uses the existing macOS
// /usr/bin/sips and /usr/bin/iconutil tools; ICO is a PNG-in-ICO container.
//
// Usage:
//   node scripts/branding/generate-brand-assets.mjs           # write assets + manifest
//   node scripts/branding/generate-brand-assets.mjs --check   # rebuild in a temp dir and compare
//
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { deflateSync, inflateSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BRAND = join(ROOT, 'brand', 'vanthor');
const ASSET_VERSION = 'VANTHOR-1';
const CHECK = process.argv.includes('--check');
const unknownArgs = process.argv.slice(2).filter((arg) => arg !== '--check');
if (unknownArgs.length) {
  console.error(`Unknown argument(s): ${unknownArgs.join(' ')}`);
  console.error('Usage: node scripts/branding/generate-brand-assets.mjs [--check]');
  process.exit(2);
}

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

// Founder-approved palette. Do not add or recolour inks here.
const PALETTE = Object.freeze({
  obsidian: '#141614',
  warmIvory: '#F4F3EF',
  graphite: '#292B32',
  platinum: '#DADCE5',
});
// `-light` means artwork FOR a light surface (Obsidian ink), which follows the
// repository's existing 53B suffix convention. `-dark` means FOR a dark surface.
const SURFACE_INK = Object.freeze({ light: PALETTE.obsidian, dark: PALETTE.warmIvory });

// ---------------------------------------------------------------- inputs ----
const tokensPath = join(BRAND, 'design-tokens.json');
const taglinePath = join(BRAND, 'tagline-outlines.json');
if (!existsSync(tokensPath)) throw new Error('Missing brand/vanthor/design-tokens.json');
if (!existsSync(taglinePath)) throw new Error('Missing brand/vanthor/tagline-outlines.json');
const tokensSource = readFileSync(tokensPath);
const taglineSource = readFileSync(taglinePath);
const tokens = JSON.parse(tokensSource.toString('utf8'));
const tagline = JSON.parse(taglineSource.toString('utf8'));
for (const [key, hex] of Object.entries(PALETTE)) {
  if (tokens.color?.palette?.[key] !== hex) throw new Error(`design-tokens.json palette.${key} must be ${hex}`);
}
const TAGLINE_TEXT = 'INTELLIGENCE. UNDER YOUR COMMAND.';
if (tagline.text !== TAGLINE_TEXT) throw new Error('tagline-outlines.json text must match the approved tagline verbatim');
if (tokens.identity?.tagline !== TAGLINE_TEXT) throw new Error('design-tokens.json identity.tagline must match the approved tagline verbatim');
if (!Array.isArray(tagline.glyphs) || tagline.glyphs.length !== tagline.glyphCount) throw new Error('tagline-outlines.json glyph data is inconsistent');
if (!tagline.glyphs.every((g) => typeof g.char === 'string' && typeof g.d === 'string' && g.d.length > 0)) throw new Error('tagline-outlines.json has an invalid glyph');
const TAGLINE_PATH = tagline.glyphs.map((glyph) => glyph.d).join(' ');
const TAGLINE_PATH_SHA256 = sha256(TAGLINE_PATH);

// ------------------------------------------------------ approved geometry ----
const SYMBOL_VIEWBOX = '0 0 84 84';
const SYMBOL_PATH = 'M44 44 H82 V63 A19 19 0 0 1 44 63 Z';
const SYMBOL_SHAPES = [
  { type: 'rect', x: 2, y: 2, width: 38, height: 38, rx: 19 },
  { type: 'rect', x: 44, y: 2, width: 38, height: 38, rx: 19 },
  { type: 'rect', x: 2, y: 44, width: 38, height: 38, rx: 19 },
  { type: 'path', d: SYMBOL_PATH },
];

const WORDMARK_VIEWBOX = '28 119 214 30';
const WORDMARK_SHAPES = [
  { type: 'path', d: 'M32 123 L43 145 L54 123' },
  { type: 'path', d: 'M62 145 L73 123 L84 145' },
  { type: 'path', d: 'M66 137 H80' },
  { type: 'path', d: 'M94 145 V123 L113 145 V123' },
  { type: 'path', d: 'M123 123 H145' },
  { type: 'path', d: 'M134 123 V145' },
  { type: 'path', d: 'M155 123 V145' },
  { type: 'path', d: 'M174 123 V145' },
  { type: 'path', d: 'M155 134 H174' },
  { type: 'rect', x: 185, y: 123, width: 19, height: 22, rx: 7 },
  { type: 'path', d: 'M215 145 V123 H227 Q237 123 237 130 Q237 137 227 137 H215' },
  { type: 'path', d: 'M226 137 L237 145' },
];

const HORIZONTAL_VIEWBOX = '0 0 320 84';
const HORIZONTAL_WORDMARK_TRANSFORM = 'translate(76 -92)';

const VERTICAL_VIEWBOX = '0 0 360 200';
const VERTICAL_SYMBOL_TRANSFORM = 'translate(60 0)';
const VERTICAL_SYMBOL_SHAPES = [
  { type: 'rect', x: 80, y: 22, width: 38, height: 38, rx: 19 },
  { type: 'rect', x: 122, y: 22, width: 38, height: 38, rx: 19 },
  { type: 'rect', x: 80, y: 64, width: 38, height: 38, rx: 19 },
  { type: 'path', d: 'M122 64 H160 V83 A19 19 0 0 1 122 83 Z' },
];
const VERTICAL_WORDMARK_TRANSFORM = 'translate(45 8)';
const TAGLINE_OPACITY = 0.65;

const APP_ICON_VIEWBOX = '0 0 1024 1024';
const APP_ICON_RX = 224;
const APP_ICON_TRANSFORM = 'translate(218 218) scale(7)';
const MASKABLE_TRANSFORM = 'translate(260 260) scale(6)';

// ----------------------------------------------------------- SVG builders ----
const shapeLines = (shapes, indent) =>
  shapes.map((shape) => shape.type === 'rect'
    ? `${indent}<rect x="${shape.x}" y="${shape.y}" width="${shape.width}" height="${shape.height}" rx="${shape.rx}"/>`
    : `${indent}<path d="${shape.d}"/>`).join('\n');

const SYMBOL_DOC = [
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${SYMBOL_VIEWBOX}" fill="currentColor" role="img" aria-labelledby="vanthor-symbol-title">`,
  '  <title id="vanthor-symbol-title">Vanthor</title>',
  shapeLines(SYMBOL_SHAPES, '  '),
  '</svg>',
  '',
].join('\n');

const WORDMARK_DOC = [
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${WORDMARK_VIEWBOX}" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" role="img" aria-labelledby="vanthor-wordmark-title">`,
  '  <title id="vanthor-wordmark-title">VANTHOR</title>',
  shapeLines(WORDMARK_SHAPES, '  '),
  '</svg>',
  '',
].join('\n');

const HORIZONTAL_DOC = [
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${HORIZONTAL_VIEWBOX}" role="img" aria-labelledby="vanthor-horizontal-title">`,
  '  <title id="vanthor-horizontal-title">Vanthor</title>',
  '  <g fill="currentColor">',
  shapeLines(SYMBOL_SHAPES, '    '),
  '  </g>',
  `  <g transform="${HORIZONTAL_WORDMARK_TRANSFORM}" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">`,
  shapeLines(WORDMARK_SHAPES, '    '),
  '  </g>',
  '</svg>',
  '',
].join('\n');

function verticalMarkup(ink, includeTagline, indent) {
  const lines = [
    `${indent}<g fill="${ink}" transform="${VERTICAL_SYMBOL_TRANSFORM}">`,
    shapeLines(VERTICAL_SYMBOL_SHAPES, `${indent}  `),
    `${indent}</g>`,
    `${indent}<g fill="none" stroke="${ink}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" transform="${VERTICAL_WORDMARK_TRANSFORM}">`,
    shapeLines(WORDMARK_SHAPES, `${indent}  `),
    `${indent}</g>`,
  ];
  if (includeTagline) lines.push(`${indent}<path d="${TAGLINE_PATH}" fill="${ink}" opacity="${TAGLINE_OPACITY}"/>`);
  return lines.join('\n');
}

function verticalDoc(ink, includeTagline) {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VERTICAL_VIEWBOX}" role="img" aria-labelledby="vanthor-vertical-title">`,
    '  <title id="vanthor-vertical-title">Vanthor</title>',
    verticalMarkup(ink, includeTagline, '  '),
    '</svg>',
    '',
  ].join('\n');
}

const VERTICAL_DOC = verticalDoc('currentColor', true);
const VERTICAL_NO_TAGLINE_DOC = verticalDoc('currentColor', false);

function appIconDoc(surface) {
  const background = surface === 'dark' ? PALETTE.obsidian : PALETTE.warmIvory;
  const ink = surface === 'dark' ? PALETTE.warmIvory : PALETTE.obsidian;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${APP_ICON_VIEWBOX}" role="img" aria-label="Vanthor application icon">`,
    `  <rect width="1024" height="1024" rx="${APP_ICON_RX}" fill="${background}"/>`,
    `  <g fill="${ink}" transform="${APP_ICON_TRANSFORM}">`,
    shapeLines(SYMBOL_SHAPES, '    '),
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
}

const APP_ICON_DARK_DOC = appIconDoc('dark');
const APP_ICON_LIGHT_DOC = appIconDoc('light');

// PWA maskable derivative: full-bleed Obsidian field, Warm Ivory symbol reduced
// to scale(6) and centred so all artwork fits the 80% safe circle. The approved
// 1024 app icon (scale 7, rounded) is NOT changed and remains the app-icon master.
const MASKABLE_DOC = [
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${APP_ICON_VIEWBOX}" role="img" aria-label="Vanthor application icon">`,
  `  <rect width="1024" height="1024" fill="${PALETTE.obsidian}"/>`,
  `  <g fill="${PALETTE.warmIvory}" transform="${MASKABLE_TRANSFORM}">`,
  shapeLines(SYMBOL_SHAPES, '    '),
  '  </g>',
  '</svg>',
  '',
].join('\n');

// Apple touch icon derivative: opaque full-bleed Obsidian square (iOS applies its
// own mask), retaining the approved app-icon symbol transform scale(7).
const TOUCH_ICON_DOC = [
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${APP_ICON_VIEWBOX}" role="img" aria-label="Vanthor application icon">`,
  `  <rect width="1024" height="1024" fill="${PALETTE.obsidian}"/>`,
  `  <g fill="${PALETTE.warmIvory}" transform="${APP_ICON_TRANSFORM}">`,
  shapeLines(SYMBOL_SHAPES, '    '),
  '  </g>',
  '</svg>',
  '',
].join('\n');

// --------------------------------------------------- mobile / store / tray ----
// Android adaptive layers: the foreground is the approved symbol only on a
// transparent layer, using the same safe-zone transform as the PWA maskable
// derivative. The background is a flat full-bleed colour resource. The launcher
// applies its own mask, so no rx=224 rounded field is baked in (no double mask).
function symbolOnlyDoc(fill, transform) {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${APP_ICON_VIEWBOX}" role="img" aria-label="Vanthor application icon">`,
    `  <g fill="${fill}" transform="${transform}">`,
    shapeLines(SYMBOL_SHAPES, '    '),
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
}
const ANDROID_FOREGROUND_DOC = symbolOnlyDoc(PALETTE.warmIvory, MASKABLE_TRANSFORM);
// Android 13+ themed icon layer: one ink on transparent; the launcher tints the
// alpha silhouette. RGB is replaced by the system, so this is not a new ink.
const ANDROID_MONOCHROME_DOC = symbolOnlyDoc(PALETTE.warmIvory, MASKABLE_TRANSFORM);

const ANDROID_DENSITIES = [
  { name: 'mdpi', scale: 1, layerPx: 108, legacyPx: 48 },
  { name: 'hdpi', scale: 1.5, layerPx: 162, legacyPx: 72 },
  { name: 'xhdpi', scale: 2, layerPx: 216, legacyPx: 96 },
  { name: 'xxhdpi', scale: 3, layerPx: 324, legacyPx: 144 },
  { name: 'xxxhdpi', scale: 4, layerPx: 432, legacyPx: 192 },
];
const ANDROID_ADAPTIVE_XML = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">',
  '    <background android:drawable="@color/ic_launcher_background" />',
  '    <foreground android:drawable="@mipmap/ic_launcher_foreground" />',
  '    <monochrome android:drawable="@mipmap/ic_launcher_monochrome" />',
  '</adaptive-icon>',
  '',
].join('\n');
const ANDROID_BACKGROUND_XML = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<resources>',
  `    <color name="ic_launcher_background">${PALETTE.obsidian}</color>`,
  '</resources>',
  '',
].join('\n');
// Farthest point of the maskable-derivative symbol from the canvas centre:
// distance to a disc centre (local 21,21 scaled by 6 and translated by 260)
// plus the disc radius (19 * 6 = 114 units). See the safe-circle assertions.
const ANDROID_ARTWORK_MAX_RADIUS_UNITS = Math.SQRT2 * (512 - (260 + 21 * 6)) + 19 * 6;
const ANDROID_ARTWORK_MAX_RADIUS_DP = (ANDROID_ARTWORK_MAX_RADIUS_UNITS * 108) / 1024;

// Platform-consumed single-colour alpha masks. These RGB values are not brand
// inks: macOS requires black, Windows badge white; both are recoloured by the OS.
const TRAY_TEMPLATE_DOC = SYMBOL_DOC.replaceAll('currentColor', '#000000');
const WINDOWS_BADGE_DOC = SYMBOL_DOC.replaceAll('currentColor', '#FFFFFF');

// Windows Store wide tile / splash: approved symbol centred on a flat full-bleed
// Obsidian field at a proportional scale; no rounded corners or mask are baked in.
const centeredSymbolTransform = (width, height, scale) =>
  `translate(${width / 2 - 42 * scale} ${height / 2 - 42 * scale}) scale(${scale})`;
function centeredSymbolFieldDoc(width, height, scale) {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Vanthor application icon">`,
    `  <rect width="${width}" height="${height}" fill="${PALETTE.obsidian}"/>`,
    `  <g fill="${PALETTE.warmIvory}" transform="${centeredSymbolTransform(width, height, scale)}">`,
    shapeLines(SYMBOL_SHAPES, '    '),
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
}
const WINDOWS_WIDE_DOC = centeredSymbolFieldDoc(310, 150, 1.5);
const WINDOWS_SPLASH_DOC = centeredSymbolFieldDoc(620, 300, 2);
const WINDOWS_SQUARE_TILES = [71, 89, 107, 142, 150, 284, 310];
const WINDOWS_TARGET_SIZES = [16, 24, 32, 48, 256];
const WINDOWS_UNPLATED_SIZES = [16, 24, 32, 48];

// iOS AppIcon.appiconset: the classic complete iPhone / iPad / App Store matrix.
const IOS_ICON_MATRIX = [
  { idiom: 'iphone', size: '20x20', scale: '2x', points: 20, factor: 2 },
  { idiom: 'iphone', size: '20x20', scale: '3x', points: 20, factor: 3 },
  { idiom: 'iphone', size: '29x29', scale: '2x', points: 29, factor: 2 },
  { idiom: 'iphone', size: '29x29', scale: '3x', points: 29, factor: 3 },
  { idiom: 'iphone', size: '40x40', scale: '2x', points: 40, factor: 2 },
  { idiom: 'iphone', size: '40x40', scale: '3x', points: 40, factor: 3 },
  { idiom: 'iphone', size: '60x60', scale: '2x', points: 60, factor: 2 },
  { idiom: 'iphone', size: '60x60', scale: '3x', points: 60, factor: 3 },
  { idiom: 'ipad', size: '20x20', scale: '1x', points: 20, factor: 1 },
  { idiom: 'ipad', size: '20x20', scale: '2x', points: 20, factor: 2 },
  { idiom: 'ipad', size: '29x29', scale: '1x', points: 29, factor: 1 },
  { idiom: 'ipad', size: '29x29', scale: '2x', points: 29, factor: 2 },
  { idiom: 'ipad', size: '40x40', scale: '1x', points: 40, factor: 1 },
  { idiom: 'ipad', size: '40x40', scale: '2x', points: 40, factor: 2 },
  { idiom: 'ipad', size: '76x76', scale: '1x', points: 76, factor: 1 },
  { idiom: 'ipad', size: '76x76', scale: '2x', points: 76, factor: 2 },
  { idiom: 'ipad', size: '83.5x83.5', scale: '2x', points: 83.5, factor: 2 },
  { idiom: 'ios-marketing', size: '1024x1024', scale: '1x', points: 1024, factor: 1 },
];
const iosPixelSizes = [...new Set(IOS_ICON_MATRIX.map((entry) => Math.round(entry.points * entry.factor)))]
  .sort((a, b) => a - b);

// macOS menu bar template images: 16/18 pt at 1x and @2x. Pure black + alpha.
const TRAY_TEMPLATE_VARIANTS = [
  { file: 'vanthor-tray-16Template.png', points: 16, scale: 1, pixels: 16 },
  { file: 'vanthor-tray-16Template@2x.png', points: 16, scale: 2, pixels: 32 },
  { file: 'vanthor-tray-18Template.png', points: 18, scale: 1, pixels: 18 },
  { file: 'vanthor-tray-18Template@2x.png', points: 18, scale: 2, pixels: 36 },
];

function framedLockupDoc({ width, height, background, ink, transform, label, includeTagline = true }) {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${label}">`,
    `  <rect width="${width}" height="${height}" fill="${background}"/>`,
    `  <g transform="${transform}">`,
    verticalMarkup(ink, includeTagline, '    '),
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
}

const PROSE_TAGLINE = 'Intelligence. Under Your Command.';
const OG_LABEL = `Vanthor — ${PROSE_TAGLINE}`;
const OG_DOC = framedLockupDoc({
  width: 1200, height: 630, background: PALETTE.obsidian, ink: PALETTE.warmIvory,
  transform: 'translate(150 65) scale(2.5)', label: OG_LABEL,
});

const SPLASH_DEFS = [
  { name: 'splash-1080x1920', width: 1080, height: 1920, transform: 'translate(0 660) scale(3)' },
  { name: 'splash-1920x1080', width: 1920, height: 1080, transform: 'translate(384 220) scale(3.2)' },
];

function splashDoc(splash, surface) {
  const background = surface === 'dark' ? PALETTE.obsidian : PALETTE.warmIvory;
  const ink = surface === 'dark' ? PALETTE.warmIvory : PALETTE.obsidian;
  return framedLockupDoc({
    width: splash.width, height: splash.height, background, ink,
    transform: splash.transform, label: OG_LABEL,
  });
}

// ---------------------------------------------------------- output store ----
const out = new Map();
const meta = new Map();
const add = (rel, value, info = {}) => {
  if (out.has(rel)) throw new Error(`Duplicate generated path: ${rel}`);
  out.set(rel, Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8'));
  meta.set(rel, info);
};
const addPng = (rel, png, info = {}) => {
  if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error(`Not a PNG: ${rel}`);
  add(rel, png, { kind: 'png', width: png.readUInt32BE(16), height: png.readUInt32BE(20), ...info });
};
const replaceInk = (doc, surface) => doc.replaceAll('currentColor', SURFACE_INK[surface]);

// Canonical currentColor SVGs + explicit light/dark variants + mono aliases.
const LOGO_DEFS = [
  { name: 'symbol', viewBox: SYMBOL_VIEWBOX, doc: SYMBOL_DOC, kind: 'logo-symbol', tagline: false },
  { name: 'wordmark', viewBox: WORDMARK_VIEWBOX, doc: WORDMARK_DOC, kind: 'logo-wordmark', tagline: false },
  { name: 'horizontal', viewBox: HORIZONTAL_VIEWBOX, doc: HORIZONTAL_DOC, kind: 'logo-horizontal', tagline: false },
  { name: 'vertical', viewBox: VERTICAL_VIEWBOX, doc: VERTICAL_DOC, kind: 'logo-vertical-tagline', tagline: true },
  { name: 'vertical-no-tagline', viewBox: VERTICAL_VIEWBOX, doc: VERTICAL_NO_TAGLINE_DOC, kind: 'logo-vertical', tagline: false },
];
for (const def of LOGO_DEFS) {
  const base = `svg/vanthor-${def.name}.svg`;
  add(base, def.doc, { kind: 'svg', role: def.kind, viewBox: def.viewBox, ink: 'currentColor', tagline: def.tagline });
  for (const surface of ['light', 'dark']) {
    add(`svg/vanthor-${def.name}-${surface}.svg`, replaceInk(def.doc, surface), {
      kind: 'svg', role: `${def.kind}-${surface}`, viewBox: def.viewBox, ink: SURFACE_INK[surface], surface, tagline: def.tagline,
    });
  }
  add(`svg/mono/vanthor-${def.name}-mono.svg`, def.doc, {
    kind: 'svg', role: 'mono-currentColor', viewBox: def.viewBox, ink: 'currentColor', aliasOf: base, tagline: def.tagline,
  });
}

add('app-icons/svg/vanthor-app-icon-dark.svg', APP_ICON_DARK_DOC, {
  kind: 'svg', role: 'app-icon-dark', viewBox: APP_ICON_VIEWBOX, background: PALETTE.obsidian, ink: PALETTE.warmIvory,
});
add('app-icons/svg/vanthor-app-icon-light.svg', APP_ICON_LIGHT_DOC, {
  kind: 'svg', role: 'app-icon-light', viewBox: APP_ICON_VIEWBOX, background: PALETTE.warmIvory, ink: PALETTE.obsidian,
});
add('app-icons/svg/vanthor-maskable.svg', MASKABLE_DOC, {
  kind: 'svg', role: 'app-icon-maskable', viewBox: APP_ICON_VIEWBOX, background: PALETTE.obsidian, ink: PALETTE.warmIvory,
});
add('app-icons/svg/vanthor-app-icon-touch.svg', TOUCH_ICON_DOC, {
  kind: 'svg', role: 'app-icon-touch', viewBox: APP_ICON_VIEWBOX, background: PALETTE.obsidian, ink: PALETTE.warmIvory,
});

// ------------------------------------------------------------ rasterisers ----
function needDarwinTools() {
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/sips') || !existsSync('/usr/bin/iconutil')) {
    throw new Error('VANTHOR raster generation needs macOS /usr/bin/sips and /usr/bin/iconutil (offline, no paid tools).');
  }
}

function withSize(doc, width, height) {
  if (!doc.startsWith('<svg ')) throw new Error('SVG document has no root element');
  const open = doc.slice(0, doc.indexOf('>') + 1);
  const normalized = open
    .replace(/\swidth="[^"]*"/g, '')
    .replace(/\sheight="[^"]*"/g, '')
    .replace('<svg ', `<svg width="${width}" height="${height}" `);
  return normalized + doc.slice(open.length);
}

function makeTempTools(tmp) {
  let sequence = 0;
  const rasterize = (doc, width, height, label = 'raster') => {
    const id = ++sequence;
    const svgFile = join(tmp, `${String(id).padStart(3, '0')}-${label}.svg`);
    const pngFile = join(tmp, `${String(id).padStart(3, '0')}-${label}.png`);
    writeFileSync(svgFile, withSize(doc, width, height));
    const result = spawnSync('/usr/bin/sips', ['-s', 'format', 'png', svgFile, '--out', pngFile], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`sips failed for ${label} (${width}x${height}): ${result.stderr || result.stdout}`);
    const png = readFileSync(pngFile);
    if (png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) {
      throw new Error(`sips returned ${png.readUInt32BE(16)}x${png.readUInt32BE(20)} for ${label}; expected ${width}x${height}`);
    }
    return png;
  };
  return { rasterize };
}

// PNG-in-ICO container (valid for Windows Vista+): ICONDIR + ICONDIRENTRY[] + PNG payloads.
function pngInIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);
  const directory = Buffer.alloc(16 * entries.length);
  let offset = header.length + directory.length;
  entries.forEach(({ size, png }, index) => {
    const at = index * 16;
    directory[at] = size >= 256 ? 0 : size; // 0 means 256
    directory[at + 1] = size >= 256 ? 0 : size;
    directory[at + 2] = 0; // palette count
    directory[at + 3] = 0; // reserved
    directory.writeUInt16LE(1, at + 4); // colour planes
    directory.writeUInt16LE(32, at + 6); // bits per pixel
    directory.writeUInt32LE(png.length, at + 8);
    directory.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, directory, ...entries.map((entry) => entry.png)]);
}

// sips writes every PNG as 8-bit RGBA. Apple's App Store icon rules forbid an
// alpha channel on app icons, so iOS icons are re-encoded as opaque 8-bit RGB
// after proving that every source alpha value is 255. This is a lossless colour
// transform and uses only Node's built-in zlib (no image dependency).
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}
function decodePng8(png) {
  if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('not a PNG');
  let off = 8;
  let header = null;
  const idat = [];
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString('ascii', off + 4, off + 8);
    const data = png.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      header = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), bitDepth: data[8], colorType: data[9], interlace: data[12] };
    } else if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  if (!header) throw new Error('PNG has no IHDR');
  if (header.bitDepth !== 8 || header.interlace !== 0 || ![2, 6].includes(header.colorType)) {
    throw new Error(`Unsupported PNG format for alpha stripping: ${JSON.stringify(header)}`);
  }
  const bpp = header.colorType === 6 ? 4 : 3;
  const stride = header.width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length !== header.height * (stride + 1)) throw new Error('Unexpected PNG raster length');
  const out = Buffer.alloc(header.height * stride);
  let pos = 0;
  for (let y = 0; y < header.height; y++) {
    const filter = raw[pos++];
    for (let x = 0; x < stride; x++) {
      const value = raw[pos++];
      const left = x >= bpp ? out[y * stride + x - bpp] : 0;
      const up = y > 0 ? out[(y - 1) * stride + x] : 0;
      const ul = y > 0 && x >= bpp ? out[(y - 1) * stride + x - bpp] : 0;
      let pred = 0;
      if (filter === 1) pred = left;
      else if (filter === 2) pred = up;
      else if (filter === 3) pred = Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - ul;
        const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - ul);
        pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : ul;
      } else if (filter !== 0) throw new Error(`Unsupported PNG filter ${filter}`);
      out[y * stride + x] = (value + pred) & 255;
    }
  }
  return { width: header.width, height: header.height, colorType: header.colorType, bpp, data: out };
}
function opaqueRgbPng(png) {
  const decoded = decodePng8(png);
  if (decoded.colorType === 2) return png;
  if (decoded.colorType !== 6) throw new Error('Expected an RGBA PNG to convert');
  const { width, height, data } = decoded;
  const stride = width * 3;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const source = (y * width + x) * 4;
      if (data[source + 3] !== 255) throw new Error(`iOS icon source is not opaque at ${x},${y} (alpha ${data[source + 3]})`);
      data.copy(raw, row + 1 + x * 3, source, source + 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour, no alpha
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------- generate ----
needDarwinTools();
const tmp = mkdtempSync(join(tmpdir(), 'vanthor-brand-'));
try {
  const { rasterize } = makeTempTools(tmp);

  // 1024 PNG masters for both founder-approved app-icon surface variants.
  for (const surface of ['dark', 'light']) {
    const doc = surface === 'dark' ? APP_ICON_DARK_DOC : APP_ICON_LIGHT_DOC;
    addPng(`app-icons/png/vanthor-app-icon-${surface}-1024.png`, rasterize(doc, 1024, 1024, `app-icon-${surface}`), {
      role: 'app-icon-master', surface, background: surface === 'dark' ? PALETTE.obsidian : PALETTE.warmIvory,
      ink: SURFACE_INK[surface],
    });
  }

  // PWA "any" icons: the approved rounded dark app icon at each size.
  for (const size of [192, 512]) {
    addPng(`app-icons/pwa/icon-${size}.png`, rasterize(APP_ICON_DARK_DOC, size, size, `pwa-${size}`), {
      role: 'pwa-icon-any', surface: 'dark',
    });
  }
  // Maskable: full-bleed derivative at the safe size.
  for (const size of [192, 512]) {
    addPng(`app-icons/pwa/maskable-${size}.png`, rasterize(MASKABLE_DOC, size, size, `maskable-${size}`), {
      role: 'pwa-icon-maskable', surface: 'dark',
    });
  }
  // Apple touch: opaque full-bleed Obsidian derivative.
  addPng('app-icons/pwa/apple-touch-icon-180.png', rasterize(TOUCH_ICON_DOC, 180, 180, 'touch-180'), {
    role: 'apple-touch-icon', surface: 'dark',
  });

  // Linux launcher PNGs.
  for (const size of [256, 512]) {
    addPng(`app-icons/linux/vanthor-${size}.png`, rasterize(APP_ICON_DARK_DOC, size, size, `linux-${size}`), {
      role: 'linux-app-icon', surface: 'dark',
    });
  }

  // Favicon PNGs and PNG-in-ICO container (dark app icon at 16/32/48).
  const faviconEntries = [];
  for (const size of [16, 32, 48]) {
    const png = rasterize(APP_ICON_DARK_DOC, size, size, `favicon-${size}`);
    addPng(`favicon/favicon-${size}.png`, png, { role: 'favicon', surface: 'dark' });
    faviconEntries.push({ size, png });
  }
  add('favicon/favicon.ico', pngInIco(faviconEntries), {
    kind: 'ico', role: 'favicon-multi', sizes: faviconEntries.map((entry) => entry.size), container: 'PNG-in-ICO',
  });

  // Windows multi-size ICO.
  const windowsEntries = [];
  for (const size of [16, 24, 32, 48, 64, 128, 256]) {
    windowsEntries.push({ size, png: rasterize(APP_ICON_DARK_DOC, size, size, `win-${size}`) });
  }
  add('app-icons/windows/Vanthor.ico', pngInIco(windowsEntries), {
    kind: 'ico', role: 'windows-app-icon', sizes: windowsEntries.map((entry) => entry.size), container: 'PNG-in-ICO',
  });

  // macOS .iconset + .icns via iconutil.
  const iconsetDir = join(tmp, 'Vanthor.iconset');
  mkdirSync(iconsetDir, { recursive: true });
  const iconsetFiles = [
    ['icon_16x16.png', 16],
    ['icon_16x16@2x.png', 32],
    ['icon_32x32.png', 32],
    ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128],
    ['icon_128x128@2x.png', 256],
    ['icon_256x256.png', 256],
    ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512],
    ['icon_512x512@2x.png', 1024],
  ];
  const iconsetPngCache = new Map();
  for (const [fileName, size] of iconsetFiles) {
    if (!iconsetPngCache.has(size)) iconsetPngCache.set(size, rasterize(APP_ICON_DARK_DOC, size, size, `macos-${size}`));
    const png = iconsetPngCache.get(size);
    writeFileSync(join(iconsetDir, fileName), png);
    addPng(`app-icons/macos/Vanthor.iconset/${fileName}`, png, { role: 'macos-iconset', surface: 'dark' });
  }
  const icnsFile = join(tmp, 'Vanthor.icns');
  const iconutil = spawnSync('/usr/bin/iconutil', ['-c', 'icns', iconsetDir, '-o', icnsFile], { encoding: 'utf8' });
  if (iconutil.status !== 0) throw new Error(`iconutil failed: ${iconutil.stderr || iconutil.stdout}`);
  const icns = readFileSync(icnsFile);
  if (icns.subarray(0, 4).toString('ascii') !== 'icns') throw new Error('iconutil did not produce an icns container');
  if (icns.readUInt32BE(4) !== icns.length) throw new Error('icns declared length does not match the generated bytes');
  add('app-icons/macos/Vanthor.icns', icns, {
    kind: 'icns', role: 'macos-app-icon', surface: 'dark', sizes: [16, 32, 64, 128, 256, 512, 1024],
  });

  // Android adaptive icon: colour-resource background + transparent surrogate
  // layers at 108 dp; legacy fallbacks are the approved rounded app icon at 48 dp.
  for (const density of ANDROID_DENSITIES) {
    const base = `app-icons/android/res/mipmap-${density.name}`;
    addPng(`${base}/ic_launcher_foreground.png`, rasterize(ANDROID_FOREGROUND_DOC, density.layerPx, density.layerPx, `android-${density.name}-foreground`), {
      role: 'android-adaptive-foreground', density: density.name, densityScale: density.scale, dp: 108,
      surface: 'dark', ink: PALETTE.warmIvory, transparent: true, ref: 'geometry.androidAdaptive.foreground',
    });
    addPng(`${base}/ic_launcher_monochrome.png`, rasterize(ANDROID_MONOCHROME_DOC, density.layerPx, density.layerPx, `android-${density.name}-monochrome`), {
      role: 'android-adaptive-monochrome', density: density.name, densityScale: density.scale, dp: 108,
      ink: PALETTE.warmIvory, transparent: true, mask: 'alpha-tinted-by-launcher', ref: 'geometry.androidAdaptive.monochrome',
    });
    addPng(`${base}/ic_launcher.png`, rasterize(APP_ICON_DARK_DOC, density.legacyPx, density.legacyPx, `android-${density.name}-legacy`), {
      role: 'android-legacy-icon', density: density.name, densityScale: density.scale, dp: 48,
      surface: 'dark', ink: PALETTE.warmIvory, ref: 'geometry.androidAdaptive.legacy',
    });
  }
  for (const [fileName, role] of [['ic_launcher.xml', 'android-adaptive-icon'], ['ic_launcher_round.xml', 'android-adaptive-icon-round']]) {
    add(`app-icons/android/res/mipmap-anydpi-v26/${fileName}`, ANDROID_ADAPTIVE_XML, {
      kind: 'xml', role, ref: 'geometry.androidAdaptive',
    });
  }
  add('app-icons/android/res/values/ic_launcher_background.xml', ANDROID_BACKGROUND_XML, {
    kind: 'xml', role: 'android-adaptive-background-colour', colour: PALETTE.obsidian,
  });

  // iOS AppIcon.appiconset: opaque RGB PNGs (no alpha channel) at every classic
  // iPhone/iPad/marketing size; the approved full-bleed touch derivative.
  for (const size of iosPixelSizes) {
    const png = opaqueRgbPng(rasterize(TOUCH_ICON_DOC, size, size, `ios-appicon-${size}`));
    addPng(`app-icons/ios/AppIcon.appiconset/AppIcon-${size}.png`, png, {
      role: 'ios-app-icon', source: 'touchDerivative', surface: 'dark', ink: PALETTE.warmIvory,
      opaque: true, hasAlpha: false, colorType: 2, symbolTransform: APP_ICON_TRANSFORM,
      ref: 'geometry.iosAppIcon',
    });
  }
  const iosContents = {
    images: IOS_ICON_MATRIX.map((entry) => ({
      filename: `AppIcon-${Math.round(entry.points * entry.factor)}.png`,
      idiom: entry.idiom,
      scale: entry.scale,
      size: entry.size,
    })),
    info: { author: 'xcode', version: 1 },
  };
  add('app-icons/ios/AppIcon.appiconset/Contents.json', `${JSON.stringify(iosContents, null, 2)}\n`, {
    kind: 'json', role: 'ios-appiconset-contents', entries: IOS_ICON_MATRIX.length, uniquePngs: iosPixelSizes.length,
  });

  // Windows Store / MSIX tile, wide, splash, badge and taskbar-logo assets.
  const WIN_STORE = 'app-icons/windows-store/Assets';
  for (const size of WINDOWS_SQUARE_TILES) {
    addPng(`${WIN_STORE}/Square${size}x${size}Logo.png`, rasterize(TOUCH_ICON_DOC, size, size, `win-store-square-${size}`), {
      role: 'windows-store-square-tile-logo', source: 'touchDerivative', surface: 'dark', ink: PALETTE.warmIvory,
      symbolTransform: APP_ICON_TRANSFORM, ref: 'geometry.windowsStore.squareTiles',
    });
  }
  addPng(`${WIN_STORE}/Wide310x150Logo.png`, rasterize(WINDOWS_WIDE_DOC, 310, 150, 'win-store-wide'), {
    role: 'windows-store-wide-tile-logo', source: 'symbol-on-obsidian-field', surface: 'dark', ink: PALETTE.warmIvory,
    symbolTransform: centeredSymbolTransform(310, 150, 1.5), ref: 'geometry.windowsStore.wideTile',
  });
  addPng(`${WIN_STORE}/SplashScreen.png`, rasterize(WINDOWS_SPLASH_DOC, 620, 300, 'win-store-splash'), {
    role: 'windows-store-splash-screen', source: 'symbol-on-obsidian-field', surface: 'dark', ink: PALETTE.warmIvory,
    symbolTransform: centeredSymbolTransform(620, 300, 2), ref: 'geometry.windowsStore.splashScreen',
  });
  addPng(`${WIN_STORE}/StoreLogo.png`, rasterize(APP_ICON_DARK_DOC, 50, 50, 'win-store-storelogo'), {
    role: 'windows-store-logo', source: 'appIcon.dark', surface: 'dark', ink: PALETTE.warmIvory,
    symbolTransform: APP_ICON_TRANSFORM, ref: 'geometry.windowsStore.appIconPlates',
  });
  addPng(`${WIN_STORE}/Square44x44Logo.png`, rasterize(APP_ICON_DARK_DOC, 44, 44, 'win-store-44'), {
    role: 'windows-store-square-44-logo', source: 'appIcon.dark', surface: 'dark', ink: PALETTE.warmIvory,
    symbolTransform: APP_ICON_TRANSFORM, ref: 'geometry.windowsStore.appIconPlates',
  });
  for (const size of WINDOWS_TARGET_SIZES) {
    addPng(`${WIN_STORE}/Square44x44Logo.targetsize-${size}.png`, rasterize(APP_ICON_DARK_DOC, size, size, `win-store-target-${size}`), {
      role: 'windows-store-targetsize-logo', source: 'appIcon.dark', surface: 'dark', ink: PALETTE.warmIvory,
      symbolTransform: APP_ICON_TRANSFORM, ref: 'geometry.windowsStore.targetSizes',
    });
  }
  for (const variant of [{ suffix: 'altform-unplated', surface: 'dark' }, { suffix: 'altform-lightunplated', surface: 'light' }]) {
    for (const size of WINDOWS_UNPLATED_SIZES) {
      const doc = replaceInk(SYMBOL_DOC, variant.surface);
      addPng(`${WIN_STORE}/Square44x44Logo.${variant.suffix}_targetsize-${size}.png`, rasterize(doc, size, size, `win-store-${variant.suffix}-${size}`), {
        role: `windows-store-${variant.suffix}`, source: 'symbol', surface: variant.surface, ink: SURFACE_INK[variant.surface],
        transparent: true, symbolTransform: `viewBox ${SYMBOL_VIEWBOX}`,
        ref: variant.suffix === 'altform-unplated' ? 'geometry.windowsStore.unplated' : 'geometry.windowsStore.lightUnplated',
      });
    }
  }
  addPng(`${WIN_STORE}/BadgeLogo.png`, rasterize(WINDOWS_BADGE_DOC, 24, 24, 'win-store-badge'), {
    role: 'windows-store-badge-logo', ink: '#FFFFFF', mask: 'white-on-transparent', transparent: true,
    ref: 'geometry.windowsStore.badge',
  });

  // Tray: transparent symbol-only PNGs in both approved inks (`-light` = for light surfaces).
  for (const surface of ['light', 'dark']) {
    for (const size of [16, 24, 32, 48]) {
      const doc = replaceInk(SYMBOL_DOC, surface);
      addPng(`tray/tray-${surface}-${size}.png`, rasterize(doc, size, size, `tray-${surface}-${size}`), {
        role: 'tray-symbol', surface, ink: SURFACE_INK[surface],
      });
    }
  }
  // macOS NSImage template images: pure black RGB + alpha only, named *Template
  // (with the @2x suffix appended), with 16/18 pt logical sizes at 1x and 2x.
  for (const variant of TRAY_TEMPLATE_VARIANTS) {
    addPng(`tray/macos/${variant.file}`, rasterize(TRAY_TEMPLATE_DOC, variant.pixels, variant.pixels, `tray-macos-${variant.points}-${variant.scale}x`), {
      role: 'macos-tray-template', template: true, ink: '#000000', hasAlpha: true, points: variant.points, scale: variant.scale,
      ref: 'geometry.macosTrayTemplate',
    });
  }

  // Social / Open Graph preview (Obsidian field, ivory outlined vertical lockup).
  addPng('social/og-1200x630.png', rasterize(OG_DOC, 1200, 630, 'og'), { role: 'social-open-graph', surface: 'dark' });

  // Splash images (static launch artwork; runtime wiring lives outside this slice).
  for (const splash of SPLASH_DEFS) {
    for (const surface of ['light', 'dark']) {
      const doc = splashDoc(splash, surface);
      addPng(`splash/${splash.name}-${surface}.png`, rasterize(doc, splash.width, splash.height, `${splash.name}-${surface}`), {
        role: 'splash', surface, ink: SURFACE_INK[surface],
      });
    }
  }

  // Minimal PWA manifest relative to this directory (not wired by this brand-only slice).
  const pwaManifest = {
    name: 'Vanthor',
    short_name: 'Vanthor',
    description: PROSE_TAGLINE,
    lang: 'en',
    dir: 'ltr',
    display: 'standalone',
    background_color: PALETTE.obsidian,
    theme_color: PALETTE.obsidian,
    start_url: '/',
    icons: [
      { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: 'maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: 'maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
  add('app-icons/pwa/manifest.webmanifest', `${JSON.stringify(pwaManifest, null, 2)}\n`, {
    kind: 'webmanifest', role: 'pwa-manifest', note: 'icon src paths are relative to brand/vanthor/app-icons/pwa/',
  });

  // ------------------------------------------------------------- manifest ----
  const files = {};
  for (const rel of [...out.keys()].sort()) {
    const bytes = out.get(rel);
    files[rel] = { sha256: sha256(bytes), bytes: bytes.length, ...meta.get(rel) };
  }
  const manifest = {
    schema: 'vanthor-brand-manifest/1',
    name: 'Vanthor brand assets',
    assetVersion: ASSET_VERSION,
    ownerApproved: true,
    approval: 'Founder-approved VANTHOR Phase 1 identity steer; original SVG geometry is authoritative.',
    scope: 'brand/vanthor only; local-only generation, no network, credentials, keychain or external downloads.',
    directory: 'brand/vanthor',
    generatedBy: 'scripts/branding/generate-brand-assets.mjs',
    command: 'node scripts/branding/generate-brand-assets.mjs',
    checkCommand: 'node scripts/branding/generate-brand-assets.mjs --check',
    determinism: 'No timestamps, host paths or random values; rerun --check to rebuild in a temp dir and compare every byte.',
    palette: PALETTE,
    surfaceInk: SURFACE_INK,
    surfaceConvention: '`-light` = artwork FOR a light surface (Obsidian ink #141614); `-dark` = artwork FOR a dark surface (Warm Ivory ink #F4F3EF). Canonical unsuffixed SVGs use currentColor.',
    semanticTokens: 'design-tokens.json',
    geometry: {
      symbol: { viewBox: SYMBOL_VIEWBOX, fill: 'currentColor', rects: SYMBOL_SHAPES.filter((s) => s.type === 'rect'), path: SYMBOL_PATH },
      wordmark: {
        viewBox: WORDMARK_VIEWBOX, fill: 'none', stroke: 'currentColor', strokeWidth: 3.5,
        strokeLinecap: 'round', strokeLinejoin: 'round', shapes: WORDMARK_SHAPES,
      },
      horizontal: { viewBox: HORIZONTAL_VIEWBOX, wordmarkTransform: HORIZONTAL_WORDMARK_TRANSFORM },
      vertical: {
        viewBox: VERTICAL_VIEWBOX, symbolTransform: VERTICAL_SYMBOL_TRANSFORM,
        symbolLocalShapes: VERTICAL_SYMBOL_SHAPES, wordmarkTransform: VERTICAL_WORDMARK_TRANSFORM,
        tagline: { text: TAGLINE_TEXT, fill: 'currentColor', opacity: TAGLINE_OPACITY, glyphCount: tagline.glyphCount, pathSha256: TAGLINE_PATH_SHA256 },
        noTaglineVariant: 'svg/vanthor-vertical-no-tagline.svg keeps the same 360x200 canvas for swap-in parity.',
      },
      appIcon: {
        viewBox: APP_ICON_VIEWBOX, cornerRadius: APP_ICON_RX, symbolTransform: APP_ICON_TRANSFORM,
        dark: { background: PALETTE.obsidian, ink: PALETTE.warmIvory },
        light: { background: PALETTE.warmIvory, ink: PALETTE.obsidian },
      },
      maskableDerivative: {
        note: 'Generated derivative, not part of the founder-specified 1024 icon: full-bleed Obsidian field, symbol scale(6) at translate(260 260) so artwork fits the 80% safe circle.',
        viewBox: APP_ICON_VIEWBOX, background: PALETTE.obsidian, ink: PALETTE.warmIvory, symbolTransform: MASKABLE_TRANSFORM,
      },
      touchDerivative: {
        note: 'Generated derivative: opaque full-bleed Obsidian 1024-viewBox square, approved app-icon symbol transform, rasterised at 180.',
        viewBox: APP_ICON_VIEWBOX, background: PALETTE.obsidian, ink: PALETTE.warmIvory, symbolTransform: APP_ICON_TRANSFORM,
      },
      social: { width: 1200, height: 630, background: PALETTE.obsidian, ink: PALETTE.warmIvory, transform: 'translate(150 65) scale(2.5)', tagline: true },
      splash: SPLASH_DEFS.map((splash) => ({ ...splash, tagline: true })),
      androidAdaptive: {
        note: 'Launcher-masked adaptive icon: flat full-bleed Obsidian colour background layer plus a transparent Warm Ivory foreground layer using the existing maskable safe-zone derivative. The launcher owns the mask; do not place the rounded rx=224 app-icon master here (double-masking).',
        viewBox: APP_ICON_VIEWBOX,
        canvasDp: 108,
        visibleViewportDp: 72,
        safeCircleDp: 66,
        background: PALETTE.obsidian,
        foreground: {
          ink: PALETTE.warmIvory, symbolTransform: MASKABLE_TRANSFORM, transparent: true,
          artworkMaxRadiusUnits: Number(ANDROID_ARTWORK_MAX_RADIUS_UNITS.toFixed(3)),
          artworkMaxRadiusDp: Number(ANDROID_ARTWORK_MAX_RADIUS_DP.toFixed(3)),
        },
        monochrome: {
          ink: PALETTE.warmIvory,
          note: 'Single-ink opaque-on-transparent alpha layer for Android 13+ themed icons; the launcher applies its own tint (RGB is replaced, not a brand colour claim).',
        },
        densities: ANDROID_DENSITIES.map((density) => ({
          name: density.name, scale: density.scale, layerPx: density.layerPx, legacyPx: density.legacyPx,
        })),
        legacy: {
          source: 'appIcon.dark', sizeDp: 48, viewBox: APP_ICON_VIEWBOX, cornerRadius: APP_ICON_RX,
          symbolTransform: APP_ICON_TRANSFORM,
          note: 'Pre-API-26 launcher raster: the approved rounded dark app icon (its rx=224 corner is part of that master).',
        },
        files: {
          adaptive: ['app-icons/android/res/mipmap-anydpi-v26/ic_launcher.xml', 'app-icons/android/res/mipmap-anydpi-v26/ic_launcher_round.xml'],
          background: 'app-icons/android/res/values/ic_launcher_background.xml',
        },
      },
      iosAppIcon: {
        note: 'iOS AppIcon.appiconset: opaque RGB PNGs (no alpha channel) at every classic iPhone/iPad/App Store size. Full-bleed Obsidian square with Warm Ivory symbol at the approved app-icon transform; iOS applies its own mask, so no rx=224 rounding is baked in.',
        source: 'touchDerivative',
        viewBox: APP_ICON_VIEWBOX,
        background: PALETTE.obsidian,
        ink: PALETTE.warmIvory,
        symbolTransform: APP_ICON_TRANSFORM,
        cornerRadius: 0,
        opaque: true,
        hasAlpha: false,
        colorType: 2,
        pixelSizes: iosPixelSizes,
        matrix: IOS_ICON_MATRIX.map((entry) => ({
          idiom: entry.idiom, size: entry.size, scale: entry.scale, points: entry.points,
          pixels: Math.round(entry.points * entry.factor),
          filename: `AppIcon-${Math.round(entry.points * entry.factor)}.png`,
        })),
      },
      windowsStore: {
        note: 'MSIX tile/splash plates are full-bleed Obsidian with a Warm Ivory symbol and no baked rounded corners or transparent margins (Windows may apply its own tile treatment). Unplated taskbar logos are transparent glyph-only: Warm Ivory for dark taskbars, Obsidian for light taskbars. The 44/Store logos and targetsize rasters are the approved rounded dark app icon (self-contained tile).',
        squareTiles: {
          sizes: WINDOWS_SQUARE_TILES, source: 'touchDerivative', background: PALETTE.obsidian, ink: PALETTE.warmIvory,
          symbolTransform: APP_ICON_TRANSFORM,
        },
        wideTile: {
          width: 310, height: 150, background: PALETTE.obsidian, ink: PALETTE.warmIvory,
          symbolTransform: centeredSymbolTransform(310, 150, 1.5),
        },
        splashScreen: {
          width: 620, height: 300, background: PALETTE.obsidian, ink: PALETTE.warmIvory,
          symbolTransform: centeredSymbolTransform(620, 300, 2),
        },
        appIconPlates: {
          source: 'appIcon.dark', files: ['StoreLogo.png', 'Square44x44Logo.png'], cornerRadius: APP_ICON_RX,
          symbolTransform: APP_ICON_TRANSFORM,
        },
        targetSizes: {
          source: 'appIcon.dark', sizes: WINDOWS_TARGET_SIZES, prefix: 'Square44x44Logo.targetsize-',
          symbolTransform: APP_ICON_TRANSFORM,
        },
        unplated: {
          source: 'symbol', sizes: WINDOWS_UNPLATED_SIZES, ink: PALETTE.warmIvory, background: 'transparent',
          prefix: 'Square44x44Logo.altform-unplated_targetsize-',
          note: 'Glyph only, no plate, no mask; for dark taskbars.',
        },
        lightUnplated: {
          source: 'symbol', sizes: WINDOWS_UNPLATED_SIZES, ink: PALETTE.obsidian, background: 'transparent',
          prefix: 'Square44x44Logo.altform-lightunplated_targetsize-',
          note: 'Glyph only, no plate, no mask; for light taskbars.',
        },
        badge: {
          width: 24, height: 24, ink: '#FFFFFF',
          note: 'White-on-transparent single-colour badge glyph; the system applies its own lock-screen presentation.',
        },
      },
      macosTrayTemplate: {
        note: 'NSImage template images: pure black RGB (#000000) plus alpha only, symbol-only, transparent outside the approved geometry. macOS recolours the alpha mask for the menu bar and vibrancy. Load with isTemplate=true; never use the coloured tray PNGs where a template is expected.',
        source: 'symbol', fill: '#000000', ink: '#000000', viewBox: SYMBOL_VIEWBOX, hasAlpha: true,
        variants: TRAY_TEMPLATE_VARIANTS.map((variant) => ({ ...variant, ref: `tray/macos/${variant.file}` })),
      },
    },
    inputs: {
      'design-tokens.json': { sha256: sha256(tokensSource), bytes: tokensSource.length },
      'tagline-outlines.json': { sha256: sha256(taglineSource), bytes: taglineSource.length },
    },
    files,
  };

  // --------------------------------------------------------------- output ----
  const manifestRel = 'manifest.json';
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  if (CHECK) {
    const problems = [];
    for (const [rel, expected] of out) {
      const file = join(BRAND, rel);
      if (!existsSync(file)) { problems.push(`missing  ${rel}`); continue; }
      if (!readFileSync(file).equals(expected)) problems.push(`changed  ${rel}`);
    }
    const manifestFile = join(BRAND, manifestRel);
    if (!existsSync(manifestFile)) problems.push(`missing  ${manifestRel}`);
    else if (!readFileSync(manifestFile).equals(manifestBytes)) problems.push(`changed  ${manifestRel}`);
    if (problems.length) {
      console.error(`VANTHOR brand assets are not deterministic / up to date (${problems.length}):`);
      for (const problem of problems.slice(0, 40)) console.error(`  ${problem}`);
      process.exitCode = 1;
    } else {
      console.log(`VANTHOR brand assets OK: ${out.size} generated files + manifest.json match the deterministic rebuild (${ASSET_VERSION}).`);
    }
  } else {
    for (const [rel, bytes] of out) {
      const file = join(BRAND, rel);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes);
    }
    writeFileSync(join(BRAND, manifestRel), manifestBytes);
    console.log(`VANTHOR brand assets written: ${out.size} generated files + manifest.json (${ASSET_VERSION}).`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
