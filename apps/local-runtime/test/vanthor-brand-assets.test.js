import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// VANTHOR-BRAND-ASSETS: Phase 1 brand package (local-only, no network).
// These assertions hard-code the founder-approved geometry; the generator is
// intentionally not imported as the source of truth for expected values.
const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const BRAND = join(ROOT, 'brand', 'vanthor');
const sha = (value) => createHash('sha256').update(value).digest('hex');
const readText = (rel) => readFileSync(join(BRAND, rel), 'utf8');
const readJson = (rel) => JSON.parse(readText(rel));
const readBytes = (rel) => readFileSync(join(BRAND, rel));

const PALETTE = { obsidian: '#141614', warmIvory: '#F4F3EF', graphite: '#292B32', platinum: '#DADCE5' };
const INKS = new Set([PALETTE.obsidian, PALETTE.warmIvory]);

function walk(dir, prefix = '') {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out;
}
const BRAND_FILES = walk(BRAND);
const SVG_FILES = BRAND_FILES.filter((file) => file.endsWith('.svg'));

// --------------------------------------------------------------- SVG parsing ----
function attrMap(text) {
  const attrs = {};
  for (const match of text.matchAll(/([^\s=<>]+)="([^"]*)"/g)) attrs[match[1]] = match[2];
  return attrs;
}
function rootAttrs(doc) {
  const match = doc.match(/^<svg\s([^>]*)>/);
  assert.ok(match, 'SVG root must start at byte 0');
  return attrMap(match[1]);
}
function shapes(doc) {
  return [...doc.matchAll(/<(rect|path)\b([^>]*?)\/>/g)].map((match) => ({ type: match[1], ...attrMap(match[2]) }));
}
function pathDs(doc) {
  return shapes(doc).filter((shape) => shape.type === 'path').map((shape) => shape.d.replace(/\s+/g, ' ').trim());
}
function groups(doc) {
  return [...doc.matchAll(/<g\b([^>]*)>/g)].map((match) => attrMap(match[1]));
}
function assertTitle(doc, id, text) {
  assert.ok(doc.includes(`<title id="${id}">${text}</title>`), `title ${id} must be ${text}`);
}

// ------------------------------------------------------ founder-approved geometry ----
const EXPECTED_SYMBOL_RECTS = [
  { x: '2', y: '2', width: '38', height: '38', rx: '19' },
  { x: '44', y: '2', width: '38', height: '38', rx: '19' },
  { x: '2', y: '44', width: '38', height: '38', rx: '19' },
];
const EXPECTED_SYMBOL_PATH = 'M44 44 H82 V63 A19 19 0 0 1 44 63 Z';
const EXPECTED_SYMBOL_SHAPES = [
  ...EXPECTED_SYMBOL_RECTS.map((rect) => ({ type: 'rect', ...rect })),
  { type: 'path', d: EXPECTED_SYMBOL_PATH },
];
const EXPECTED_WORDMARK_PATHS = [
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
];
const EXPECTED_WORDMARK_RECT = { x: '185', y: '123', width: '19', height: '22', rx: '7' };
const EXPECTED_WORDMARK_SHAPES = [
  ...EXPECTED_WORDMARK_PATHS.slice(0, 9).map((d) => ({ type: 'path', d })),
  { type: 'rect', ...EXPECTED_WORDMARK_RECT },
  ...EXPECTED_WORDMARK_PATHS.slice(9).map((d) => ({ type: 'path', d })),
];
const EXPECTED_VERTICAL_SYMBOL_SHAPES = [
  { type: 'rect', x: '80', y: '22', width: '38', height: '38', rx: '19' },
  { type: 'rect', x: '122', y: '22', width: '38', height: '38', rx: '19' },
  { type: 'rect', x: '80', y: '64', width: '38', height: '38', rx: '19' },
  { type: 'path', d: 'M122 64 H160 V83 A19 19 0 0 1 122 83 Z' },
];
const EXPECTED_TAGLINE_TEXT = 'INTELLIGENCE. UNDER YOUR COMMAND.';
const EXPECTED_PROSE_TAGLINE = 'Intelligence. Under Your Command.';
const EXPECTED_PROSE_OG_LABEL = `Vanthor — ${EXPECTED_PROSE_TAGLINE}`;

// ------------------------------------------------------------ PNG / ICO / ICNS ----
function pngRgba(bytes) {
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG signature');
  let off = 8; let width = 0, height = 0, colorType = 0, bitDepth = 0, interlace = 0;
  const idat = [];
  while (off < bytes.length) {
    const len = bytes.readUInt32BE(off);
    const type = bytes.toString('ascii', off + 4, off + 8);
    const data = bytes.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    }
    if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  assert.equal(bitDepth, 8);
  assert.ok(colorType === 6 || colorType === 2, 'expected 8-bit RGB/RGBA PNG');
  assert.equal(interlace, 0);
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  assert.equal(raw.length, height * (stride + 1));
  const out = Buffer.alloc(height * stride);
  let pos = 0;
  for (let y = 0; y < height; y++) {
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
      } else assert.equal(filter, 0);
      out[y * stride + x] = (value + pred) & 255;
    }
  }
  return { width, height, colorType, bpp, data: out };
}
function px(decoded, x, y) {
  const i = (y * decoded.width + x) * decoded.bpp;
  return [decoded.data[i], decoded.data[i + 1], decoded.data[i + 2], decoded.bpp === 4 ? decoded.data[i + 3] : 255];
}
const OBSIDIAN_RGB = [20, 22, 20, 255];
const IVORY_RGB = [244, 243, 239, 255];
function countRgb(decoded, rgb, minAlpha = 250) {
  let count = 0;
  for (let i = 0; i < decoded.data.length; i += decoded.bpp) {
    if (decoded.bpp === 4 && decoded.data[i + 3] < minAlpha) continue;
    if (decoded.data[i] === rgb[0] && decoded.data[i + 1] === rgb[1] && decoded.data[i + 2] === rgb[2]) count++;
  }
  return count;
}
function icoSizes(bytes) {
  assert.equal(bytes.readUInt16LE(0), 0);
  assert.equal(bytes.readUInt16LE(2), 1);
  const count = bytes.readUInt16LE(4);
  const sizes = [];
  for (let i = 0; i < count; i++) {
    const at = 6 + 16 * i;
    const width = bytes[at] || 256;
    const height = bytes[at + 1] || 256;
    assert.equal(width, height);
    assert.equal(bytes.readUInt16LE(at + 4), 1);
    assert.equal(bytes.readUInt16LE(at + 6), 32);
    const size = bytes.readUInt32LE(at + 8);
    const offset = bytes.readUInt32LE(at + 12);
    assert.equal(bytes.subarray(offset, offset + 8).toString('hex'), '89504e470d0a1a0a', 'ICO payload is a PNG');
    const png = pngRgba(bytes.subarray(offset, offset + size));
    assert.deepEqual([png.width, png.height], [width, height]);
    sizes.push(width);
  }
  return sizes.sort((a, b) => a - b);
}
function icnsChunks(bytes) {
  assert.equal(bytes.subarray(0, 4).toString('ascii'), 'icns');
  assert.equal(bytes.readUInt32BE(4), bytes.length);
  const chunks = [];
  let off = 8;
  while (off < bytes.length) {
    const type = bytes.toString('ascii', off, off + 4);
    const length = bytes.readUInt32BE(off + 4);
    assert.ok(length >= 8 && off + length <= bytes.length, `ICNS chunk ${type}`);
    chunks.push({ type, length, payload: bytes.subarray(off + 8, off + length) });
    off += length;
  }
  assert.equal(off, bytes.length);
  return chunks;
}

// ----------------------------------------------------------------------- tests ----
test('VANTHOR canonical SVGs carry the exact founder-approved geometry and accessible titles', () => {
  const symbol = readText('svg/vanthor-symbol.svg');
  assert.deepEqual(rootAttrs(symbol), {
    xmlns: 'http://www.w3.org/2000/svg', viewBox: '0 0 84 84', fill: 'currentColor', role: 'img', 'aria-labelledby': 'vanthor-symbol-title',
  });
  assert.deepEqual(shapes(symbol), EXPECTED_SYMBOL_SHAPES);
  assertTitle(symbol, 'vanthor-symbol-title', 'Vanthor');

  const wordmark = readText('svg/vanthor-wordmark.svg');
  assert.deepEqual(rootAttrs(wordmark), {
    xmlns: 'http://www.w3.org/2000/svg', viewBox: '28 119 214 30', fill: 'none', stroke: 'currentColor',
    'stroke-width': '3.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', role: 'img',
    'aria-labelledby': 'vanthor-wordmark-title',
  });
  assert.deepEqual(shapes(wordmark), EXPECTED_WORDMARK_SHAPES);
  assert.deepEqual(pathDs(wordmark), EXPECTED_WORDMARK_PATHS);
  assertTitle(wordmark, 'vanthor-wordmark-title', 'VANTHOR');

  const horizontal = readText('svg/vanthor-horizontal.svg');
  assert.deepEqual(rootAttrs(horizontal), {
    xmlns: 'http://www.w3.org/2000/svg', viewBox: '0 0 320 84', role: 'img', 'aria-labelledby': 'vanthor-horizontal-title',
  });
  assert.deepEqual(shapes(horizontal), [...EXPECTED_SYMBOL_SHAPES, ...EXPECTED_WORDMARK_SHAPES]);
  assert.deepEqual(groups(horizontal), [
    { fill: 'currentColor' },
    { transform: 'translate(76 -92)', fill: 'none', stroke: 'currentColor', 'stroke-width': '3.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
  ]);
  assertTitle(horizontal, 'vanthor-horizontal-title', 'Vanthor');

  const taglineOutlines = readJson('tagline-outlines.json');
  assert.equal(taglineOutlines.text, EXPECTED_TAGLINE_TEXT);
  assert.equal(taglineOutlines.glyphCount, 30);
  assert.equal(taglineOutlines.glyphs.length, 30);
  assert.deepEqual(taglineOutlines.sourceSpec, {
    x: 180, y: 180, fontFamily: 'system-ui, sans-serif', fontSize: 8, letterSpacing: 2,
    textAnchor: 'middle', fill: 'currentColor', opacity: 0.65,
  });
  const taglinePath = taglineOutlines.glyphs.map((glyph) => glyph.d).join(' ');

  const vertical = readText('svg/vanthor-vertical.svg');
  assert.deepEqual(rootAttrs(vertical), {
    xmlns: 'http://www.w3.org/2000/svg', viewBox: '0 0 360 200', role: 'img', 'aria-labelledby': 'vanthor-vertical-title',
  });
  assert.deepEqual(shapes(vertical).slice(0, 4), EXPECTED_VERTICAL_SYMBOL_SHAPES);
  assert.deepEqual(shapes(vertical).slice(4, 16), EXPECTED_WORDMARK_SHAPES);
  const taglineShape = shapes(vertical)[16];
  assert.equal(taglineShape.type, 'path');
  assert.equal(taglineShape.d, taglinePath);
  assert.equal(taglineShape.fill, 'currentColor');
  assert.equal(taglineShape.opacity, '0.65');
  assert.equal(shapes(vertical).length, 17);
  assert.deepEqual(groups(vertical), [
    { fill: 'currentColor', transform: 'translate(60 0)' },
    { fill: 'none', stroke: 'currentColor', 'stroke-width': '3.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', transform: 'translate(45 8)' },
  ]);
  assertTitle(vertical, 'vanthor-vertical-title', 'Vanthor');
  assert.doesNotMatch(vertical, /<text\b|font-family|font-size/i, 'vertical lockup must be path-based, no font');

  const verticalNoTagline = readText('svg/vanthor-vertical-no-tagline.svg');
  assert.deepEqual(rootAttrs(verticalNoTagline), rootAttrs(vertical));
  assert.deepEqual(shapes(verticalNoTagline), [...EXPECTED_VERTICAL_SYMBOL_SHAPES, ...EXPECTED_WORDMARK_SHAPES]);
  assert.deepEqual(groups(verticalNoTagline), groups(vertical));
  assert.equal(shapes(verticalNoTagline).length, 16);
  assertTitle(verticalNoTagline, 'vanthor-vertical-title', 'Vanthor');
});

test('light/dark variants are exact approved-ink derivations and mono aliases are byte-identical canonical currentColor SVGs', () => {
  for (const name of ['symbol', 'wordmark', 'horizontal', 'vertical', 'vertical-no-tagline']) {
    const canonical = readText(`svg/vanthor-${name}.svg`);
    assert.equal(readText(`svg/mono/vanthor-${name}-mono.svg`), canonical, `${name}: mono alias must equal canonical bytes`);
    const light = readText(`svg/vanthor-${name}-light.svg`);
    const dark = readText(`svg/vanthor-${name}-dark.svg`);
    assert.equal(light, canonical.replaceAll('currentColor', PALETTE.obsidian), `${name}: -light = for light surface (Obsidian ink)`);
    assert.equal(dark, canonical.replaceAll('currentColor', PALETTE.warmIvory), `${name}: -dark = for dark surface (Warm Ivory ink)`);
    assert.doesNotMatch(light, /currentColor/, `${name}: -light must be fixed colour`);
    assert.doesNotMatch(dark, /currentColor/, `${name}: -dark must be fixed colour`);
    assert.match(canonical, /currentColor/, `${name}: canonical inherits currentColor`);
    assert.ok(!/#[0-9a-fA-F]{3,8}/.test(canonical), `${name}: canonical stays a currentColor file`);
  }
  // Every production SVG only uses approved brand inks (or currentColor) and no gradients/shadows/etc.
  const allowedInk = new Set([PALETTE.obsidian, PALETTE.warmIvory]);
  for (const file of SVG_FILES) {
    const doc = readText(file);
    for (const match of doc.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
      assert.ok(allowedInk.has(match[0].toUpperCase()), `${file}: unapproved colour ${match[0]}`);
    }
  }
});

test('approved dark/light app icons and generated maskable/touch derivatives keep the directive transforms', () => {
  const assertApprovedAppIcon = (file, background, ink) => {
    const doc = readText(file);
    assert.deepEqual(rootAttrs(doc), {
      xmlns: 'http://www.w3.org/2000/svg', viewBox: '0 0 1024 1024', role: 'img', 'aria-label': 'Vanthor application icon',
    });
    const all = shapes(doc);
    assert.deepEqual(all[0], { type: 'rect', width: '1024', height: '1024', rx: '224', fill: background });
    assert.deepEqual(all.slice(1), EXPECTED_SYMBOL_SHAPES);
    assert.deepEqual(groups(doc), [{ fill: ink, transform: 'translate(218 218) scale(7)' }]);
  };
  assertApprovedAppIcon('app-icons/svg/vanthor-app-icon-dark.svg', PALETTE.obsidian, PALETTE.warmIvory);
  assertApprovedAppIcon('app-icons/svg/vanthor-app-icon-light.svg', PALETTE.warmIvory, PALETTE.obsidian);

  const maskable = readText('app-icons/svg/vanthor-maskable.svg');
  assert.deepEqual(rootAttrs(maskable), {
    xmlns: 'http://www.w3.org/2000/svg', viewBox: '0 0 1024 1024', role: 'img', 'aria-label': 'Vanthor application icon',
  });
  assert.deepEqual(shapes(maskable)[0], { type: 'rect', width: '1024', height: '1024', fill: PALETTE.obsidian });
  assert.deepEqual(shapes(maskable).slice(1), EXPECTED_SYMBOL_SHAPES);
  assert.deepEqual(groups(maskable), [{ fill: PALETTE.warmIvory, transform: 'translate(260 260) scale(6)' }]);
  // The generated safe-zone derivative fits the W3C maskable safe circle (centre 512,512; radius 40% of 1024).
  assert.ok(Math.hypot((260 + 82 * 6) - 512, (260 + 82 * 6) - 512) < 1024 * 0.4, 'maskable artwork must fit the 80% safe circle');

  const touch = readText('app-icons/svg/vanthor-app-icon-touch.svg');
  assert.deepEqual(shapes(touch)[0], { type: 'rect', width: '1024', height: '1024', fill: PALETTE.obsidian });
  assert.deepEqual(shapes(touch).slice(1), EXPECTED_SYMBOL_SHAPES);
  assert.deepEqual(groups(touch), [{ fill: PALETTE.warmIvory, transform: 'translate(218 218) scale(7)' }]);
});

test('design tokens keep the four approved inks, light/dark semantic roles and independent status colours', () => {
  const tokens = readJson('design-tokens.json');
  assert.deepEqual(tokens.color.palette, PALETTE);
  assert.deepEqual(tokens.color.semantic.light, {
    background: '#F4F3EF', surface: '#F4F3EF', surfaceAlt: '#DADCE5', border: '#DADCE5', borderStrong: '#292B32',
    text: '#141614', textMuted: '#292B32', accent: '#141614', onAccent: '#F4F3EF', focusRing: '#141614',
    inverseBackground: '#141614', inverseText: '#F4F3EF',
  });
  assert.deepEqual(tokens.color.semantic.dark, {
    background: '#141614', surface: '#141614', surfaceAlt: '#292B32', border: '#292B32', borderStrong: '#DADCE5',
    text: '#F4F3EF', textMuted: '#DADCE5', accent: '#F4F3EF', onAccent: '#141614', focusRing: '#F4F3EF',
    inverseBackground: '#F4F3EF', inverseText: '#141614',
  });
  for (const mode of ['light', 'dark']) {
    for (const [role, value] of Object.entries(tokens.color.semantic[mode])) {
      assert.ok(Object.values(PALETTE).includes(value), `${mode}.${role} must use an approved ink`);
    }
  }
  assert.equal(tokens.status.independent, true);
  assert.deepEqual(tokens.status.light, { success: '#06703A', warning: '#995000', danger: '#B0172A', info: '#2452C7' });
  assert.deepEqual(tokens.status.dark, { success: '#57D58D', warning: '#F0A44A', danger: '#FF8B95', info: '#8FB7FF' });
  const brandInks = new Set(Object.values(PALETTE));
  for (const mode of ['light', 'dark']) {
    for (const value of Object.values(tokens.status[mode])) assert.ok(!brandInks.has(value), 'status colours must stay independent of brand palette');
  }
  assert.equal(tokens.identity.tagline, EXPECTED_TAGLINE_TEXT);
  assert.equal(tokens.identity.wordmark, 'VANTHOR');

  function luminance(hex) {
    const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  }
  function contrast(a, b) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  }
  assert.equal(contrast(PALETTE.obsidian, PALETTE.warmIvory).toFixed(2), '16.38');
  assert.equal(contrast(PALETTE.graphite, PALETTE.warmIvory).toFixed(2), '12.73');
  assert.equal(contrast(PALETTE.platinum, PALETTE.obsidian).toFixed(2), '13.29');
  for (const mode of ['light', 'dark']) {
    const s = tokens.color.semantic[mode];
    assert.ok(contrast(s.text, s.background) >= 7, `${mode} text contrast`);
    assert.ok(contrast(s.textMuted, s.background) >= 4.5, `${mode} muted text contrast`);
    assert.ok(contrast(s.inverseText, s.inverseBackground) >= 7, `${mode} inverse text contrast`);
    assert.ok(contrast(s.accent, s.onAccent) >= 4.5, `${mode} accent contrast`);
    assert.ok(contrast(s.focusRing, s.background) >= 3, `${mode} focus ring contrast`);
    for (const [status, value] of Object.entries(tokens.status[mode])) {
      assert.ok(contrast(value, s.background) >= 4.5, `${mode} status ${status} contrast`);
    }
  }
});

test('manifest, contract paths, deterministic hashes, PNG/ICO/ICNS containers and raster dimensions are consistent', () => {
  const manifestText = readText('manifest.json');
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.schema, 'vanthor-brand-manifest/1');
  assert.equal(manifest.assetVersion, 'VANTHOR-1');
  assert.equal(manifest.ownerApproved, true);
  assert.equal(manifest.directory, 'brand/vanthor');
  assert.equal(manifest.generatedBy, 'scripts/branding/generate-brand-assets.mjs');
  assert.deepEqual(manifest.palette, PALETTE);
  assert.ok(!manifestText.includes(ROOT), 'manifest must not leak an absolute host path');
  assert.doesNotMatch(manifestText, /\d{4}-\d\d-\d\dT/, 'manifest must not embed timestamps');

  const files = manifest.files;
  assert.equal(Object.keys(files).length, 63, 'the 63 generated files are the full generated manifest surface');
  for (const [rel, entry] of Object.entries(files)) {
    assert.ok(!rel.startsWith('/') && !rel.split('/').includes('..') && !rel.includes('\\'), `safe relative path: ${rel}`);
    const bytes = readBytes(rel);
    assert.equal(bytes.length, entry.bytes, `${rel}: byte count`);
    assert.equal(sha(bytes), entry.sha256, `${rel}: sha256`);
    if (entry.kind === 'png') {
      assert.equal(bytes.readUInt32BE(16), entry.width, `${rel}: PNG width matches manifest`);
      assert.equal(bytes.readUInt32BE(20), entry.height, `${rel}: PNG height matches manifest`);
      assert.equal(bytes[24], 8, `${rel}: 8-bit PNG`);
      assert.ok([2, 6].includes(bytes[25]), `${rel}: RGB/RGBA PNG`);
    }
  }
  // The manifest is the exact set of generated files: only authored docs/inputs/manifest are excluded.
  const authored = new Set(['README.md', 'brand-guidelines.md', 'manifest.json', 'design-tokens.json', 'tagline-outlines.json']);
  assert.deepEqual(Object.keys(files).sort(), BRAND_FILES.filter((file) => !authored.has(file)).sort());
  assert.deepEqual(manifest.inputs['design-tokens.json'], { sha256: sha(readBytes('design-tokens.json')), bytes: readBytes('design-tokens.json').length });
  assert.deepEqual(manifest.inputs['tagline-outlines.json'], { sha256: sha(readBytes('tagline-outlines.json')), bytes: readBytes('tagline-outlines.json').length });
  const taglinePath = readJson('tagline-outlines.json').glyphs.map((glyph) => glyph.d).join(' ');
  assert.equal(manifest.geometry.vertical.tagline.pathSha256, sha(taglinePath));
  assert.equal(manifest.geometry.symbol.path, EXPECTED_SYMBOL_PATH);
  assert.equal(manifest.geometry.horizontal.wordmarkTransform, 'translate(76 -92)');
  assert.equal(manifest.geometry.vertical.symbolTransform, 'translate(60 0)');
  assert.equal(manifest.geometry.vertical.wordmarkTransform, 'translate(45 8)');
  assert.equal(manifest.geometry.appIcon.symbolTransform, 'translate(218 218) scale(7)');
  assert.equal(manifest.geometry.appIcon.cornerRadius, 224);

  // Exactly the lead contract paths (plus authored docs/tokens) must exist.
  const required = [
    'app-icons/macos/Vanthor.icns', 'app-icons/windows/Vanthor.ico',
    'app-icons/linux/vanthor-256.png', 'app-icons/linux/vanthor-512.png',
    'app-icons/pwa/icon-192.png', 'app-icons/pwa/icon-512.png',
    'app-icons/pwa/maskable-192.png', 'app-icons/pwa/maskable-512.png',
    'app-icons/pwa/apple-touch-icon-180.png',
    'favicon/favicon.ico', 'favicon/favicon-32.png', 'social/og-1200x630.png',
    'svg/vanthor-symbol.svg', 'svg/vanthor-wordmark.svg', 'svg/vanthor-horizontal.svg', 'svg/vanthor-vertical.svg',
    'svg/vanthor-horizontal-light.svg', 'svg/vanthor-horizontal-dark.svg',
    'svg/vanthor-vertical-light.svg', 'svg/vanthor-vertical-dark.svg',
    'design-tokens.json', 'README.md', 'brand-guidelines.md',
  ];
  for (const rel of required) assert.ok(existsSync(join(BRAND, rel)), `required contract path: ${rel}`);
  assert.ok(existsSync(join(ROOT, 'docs/brand/README.md')), 'documentation entry point exists');

  // Expected sizes for the contract rasters.
  const expectedDims = {
    'app-icons/linux/vanthor-256.png': [256, 256], 'app-icons/linux/vanthor-512.png': [512, 512],
    'app-icons/pwa/icon-192.png': [192, 192], 'app-icons/pwa/icon-512.png': [512, 512],
    'app-icons/pwa/maskable-192.png': [192, 192], 'app-icons/pwa/maskable-512.png': [512, 512],
    'app-icons/pwa/apple-touch-icon-180.png': [180, 180], 'favicon/favicon-32.png': [32, 32],
    'favicon/favicon-16.png': [16, 16], 'favicon/favicon-48.png': [48, 48],
    'app-icons/png/vanthor-app-icon-dark-1024.png': [1024, 1024], 'app-icons/png/vanthor-app-icon-light-1024.png': [1024, 1024],
    'social/og-1200x630.png': [1200, 630],
    'splash/splash-1080x1920-dark.png': [1080, 1920], 'splash/splash-1080x1920-light.png': [1080, 1920],
    'splash/splash-1920x1080-dark.png': [1920, 1080], 'splash/splash-1920x1080-light.png': [1920, 1080],
  };
  for (const [rel, [width, height]] of Object.entries(expectedDims)) {
    assert.deepEqual([files[rel].width, files[rel].height], [width, height], `${rel} dimensions`);
    assert.deepEqual([readBytes(rel).readUInt32BE(16), readBytes(rel).readUInt32BE(20)], [width, height], `${rel} PNG IHDR`);
  }
  const iconsetSizes = {};
  for (const [rel, entry] of Object.entries(files)) {
    if (rel.startsWith('app-icons/macos/Vanthor.iconset/')) {
      iconsetSizes[rel.split('/').pop()] = [entry.width, entry.height];
    }
  }
  assert.deepEqual(iconsetSizes, {
    'icon_16x16.png': [16, 16], 'icon_16x16@2x.png': [32, 32], 'icon_32x32.png': [32, 32], 'icon_32x32@2x.png': [64, 64],
    'icon_128x128.png': [128, 128], 'icon_128x128@2x.png': [256, 256], 'icon_256x256.png': [256, 256],
    'icon_256x256@2x.png': [512, 512], 'icon_512x512.png': [512, 512], 'icon_512x512@2x.png': [1024, 1024],
  });

  // ICO containers parse back to the declared sizes and PNG payloads.
  assert.deepEqual(icoSizes(readBytes('app-icons/windows/Vanthor.ico')), [16, 24, 32, 48, 64, 128, 256]);
  assert.deepEqual(icoSizes(readBytes('favicon/favicon.ico')), [16, 32, 48]);
  assert.equal(files['app-icons/windows/Vanthor.ico'].kind, 'ico');
  assert.deepEqual(files['app-icons/windows/Vanthor.ico'].sizes, [16, 24, 32, 48, 64, 128, 256]);
  assert.equal(files['favicon/favicon.ico'].container, 'PNG-in-ICO');

  // ICNS container: 10 icon chunks plus an info chunk; PNG chunks (ic10/ic09/ic08/ic07) carry PNG payloads.
  const icnsChunksList = icnsChunks(readBytes('app-icons/macos/Vanthor.icns'));
  assert.equal(icnsChunksList.length, 11);
  assert.equal(icnsChunksList.filter((chunk) => chunk.type !== 'info').length, 10);
  const icnsTypes = new Set(icnsChunksList.map((chunk) => chunk.type));
  for (const type of ['ic07', 'ic08', 'ic09', 'ic10']) {
    assert.ok(icnsTypes.has(type), `ICNS ${type}`);
    const chunk = icnsChunksList.find((entry) => entry.type === type);
    assert.equal(chunk.payload.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `ICNS ${type} PNG payload`);
  }
  assert.equal(files['app-icons/macos/Vanthor.icns'].kind, 'icns');

  // Pixels: the approved direct app icons really contain the approved inks and rounded transparency.
  const dark1024 = pngRgba(readBytes('app-icons/png/vanthor-app-icon-dark-1024.png'));
  assert.deepEqual(px(dark1024, 0, 0), [0, 0, 0, 0], 'dark icon corner is transparent outside rx=224');
  assert.deepEqual(px(dark1024, 300, 300), IVORY_RGB, 'dark icon symbol is Warm Ivory');
  assert.deepEqual(px(dark1024, 512, 512), OBSIDIAN_RGB, 'dark icon field is Obsidian');
  const light1024 = pngRgba(readBytes('app-icons/png/vanthor-app-icon-light-1024.png'));
  assert.deepEqual(px(light1024, 0, 0), [0, 0, 0, 0]);
  assert.deepEqual(px(light1024, 300, 300), OBSIDIAN_RGB, 'light icon symbol is Obsidian');
  assert.deepEqual(px(light1024, 512, 512), IVORY_RGB, 'light icon field is Warm Ivory');

  const maskable512 = pngRgba(readBytes('app-icons/pwa/maskable-512.png'));
  assert.deepEqual(px(maskable512, 0, 0), OBSIDIAN_RGB, 'maskable is full-bleed opaque Obsidian');
  assert.deepEqual(px(maskable512, 182, 182), IVORY_RGB);
  assert.ok(countRgb(maskable512, OBSIDIAN_RGB) > 100000);
  const touch180 = pngRgba(readBytes('app-icons/pwa/apple-touch-icon-180.png'));
  assert.deepEqual(px(touch180, 0, 0), OBSIDIAN_RGB, 'touch icon is opaque full-bleed');
  assert.deepEqual(px(touch180, 64, 64), IVORY_RGB);
  const favicon32 = pngRgba(readBytes('favicon/favicon-32.png'));
  assert.equal(px(favicon32, 0, 0)[3], 0, 'favicon keeps the rounded transparent corner');
  assert.deepEqual(px(favicon32, 11, 11), IVORY_RGB);
  assert.ok(countRgb(favicon32, OBSIDIAN_RGB) > 0);

  const og = pngRgba(readBytes('social/og-1200x630.png'));
  assert.deepEqual(px(og, 0, 0), OBSIDIAN_RGB);
  assert.ok(countRgb(og, IVORY_RGB) > 1000, 'OG contains ivory artwork');
  const splashDark = pngRgba(readBytes('splash/splash-1080x1920-dark.png'));
  assert.deepEqual(px(splashDark, 0, 0), OBSIDIAN_RGB);
  assert.ok(countRgb(splashDark, IVORY_RGB) > 1000);
  const splashLight = pngRgba(readBytes('splash/splash-1080x1920-light.png'));
  assert.deepEqual(px(splashLight, 0, 0), IVORY_RGB);
  assert.ok(countRgb(splashLight, OBSIDIAN_RGB) > 1000);

  const trayLight16 = pngRgba(readBytes('tray/tray-light-16.png'));
  const trayDark16 = pngRgba(readBytes('tray/tray-dark-16.png'));
  assert.equal(px(trayLight16, 0, 0)[3], 0, 'tray is transparent outside the symbol');
  assert.ok(countRgb(trayLight16, OBSIDIAN_RGB) > 0, 'tray-light carries Obsidian ink');
  assert.ok(countRgb(trayDark16, IVORY_RGB) > 0, 'tray-dark carries Warm Ivory ink');
});

test('PWA metadata and all production SVGs stay safe, palette-only and free of unapproved constructs', () => {
  const pwa = readJson('app-icons/pwa/manifest.webmanifest');
  assert.equal(pwa.name, 'Vanthor');
  assert.equal(pwa.short_name, 'Vanthor');
  assert.equal(pwa.description, EXPECTED_PROSE_TAGLINE);
  assert.equal(pwa.theme_color, PALETTE.obsidian);
  assert.equal(pwa.background_color, PALETTE.obsidian);
  assert.equal(pwa.dir, 'ltr');
  assert.deepEqual(pwa.icons.map((icon) => [icon.src, icon.sizes, icon.type, icon.purpose]), [
    ['icon-192.png', '192x192', 'image/png', 'any'],
    ['icon-512.png', '512x512', 'image/png', 'any'],
    ['maskable-192.png', '192x192', 'image/png', 'maskable'],
    ['maskable-512.png', '512x512', 'image/png', 'maskable'],
  ]);
  for (const icon of pwa.icons) {
    assert.ok(existsSync(join(BRAND, 'app-icons/pwa', icon.src)), `PWA icon exists: ${icon.src}`);
    const png = pngRgba(readFileSync(join(BRAND, 'app-icons/pwa', icon.src)));
    assert.equal(`${png.width}x${png.height}`, icon.sizes);
  }

  const allowedTags = new Set(['svg', 'title', 'rect', 'path', 'g']);
  for (const file of SVG_FILES) {
    const doc = readText(file);
    assert.ok(doc.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), `${file}: SVG 2 namespace root`);
    assert.ok(doc.endsWith('</svg>\n'), `${file}: well-formed trailing newline`);
    const tags = new Set([...doc.matchAll(/<([A-Za-z][\w:-]*)\b/g)].map((match) => match[1]));
    for (const tag of tags) assert.ok(allowedTags.has(tag), `${file}: unexpected element <${tag}>`);
    assert.doesNotMatch(doc, /<script\b|<style\b|<text\b|font-family|font-size|href\s*=|xlink:|<image\b|<use\b|<foreignObject\b|<filter\b|<linearGradient\b|<radialGradient\b|gradient|drop-shadow|box-shadow|\son[a-z]+\s*=|style\s*=|url\(|animate|set\b/i, `${file}: forbidden active/external/gradient/shadow construct`);
    assert.doesNotMatch(doc, /scale\(\s*-|matrix\(\s*-/, `${file}: mirroring/negative transforms are not approved`);
    assert.doesNotMatch(doc, /<path\b[^>]*\sd=""/, `${file}: empty path data`);
    const g = groups(doc);
    for (const group of g) assert.ok(!Object.keys(group).some((key) => key.startsWith('on')), `${file}: no event handlers`);
  }
  const iconset = SVG_FILES.filter((file) => file.startsWith('app-icons/svg/'));
  for (const file of iconset) {
    const doc = readText(file);
    assert.equal(rootAttrs(doc)['aria-label'], 'Vanthor application icon');
    assert.match(doc, /aria-label="Vanthor application icon"/);
  }
});

test('guidelines carry the canonical prose tagline and the fixed uppercase artwork wording', () => {
  const guidelines = readText('brand-guidelines.md');
  const readme = readText('README.md');
  assert.ok(existsSync(join(ROOT, 'docs/brand/README.md')));
  assert.ok(guidelines.includes(EXPECTED_PROSE_TAGLINE));
  assert.ok(guidelines.includes(EXPECTED_TAGLINE_TEXT));
  assert.ok(readme.includes(EXPECTED_PROSE_TAGLINE));
  assert.ok(readme.includes(EXPECTED_TAGLINE_TEXT));
  assert.doesNotMatch(guidelines, /Under your command/, 'prose tagline must use title case "Under Your Command."');
  assert.doesNotMatch(readme, /Under your command/, 'prose tagline must use title case "Under Your Command."');
  assert.match(guidelines, /No alterations/);
  assert.match(guidelines, /Tagline/);
});

test('generator --check reproduces every committed byte (local macOS sips/iconutil requirement)', {
  skip: process.platform !== 'darwin' || !existsSync('/usr/bin/sips') || !existsSync('/usr/bin/iconutil')
    ? 'requires the local macOS sips/iconutil toolchain for the deterministic raster rebuild' : false,
}, () => {
  const result = spawnSync(process.execPath, [join(ROOT, 'scripts/branding/generate-brand-assets.mjs'), '--check'], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /VANTHOR brand assets OK: 63 generated files \+ manifest\.json match/);
});
