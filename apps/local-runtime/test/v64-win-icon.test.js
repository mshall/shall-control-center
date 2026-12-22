// V6.4 Windows icon regression: the bundled Windows shortcut icon is the same opaque
// white rounded-square tile behind the approved 53B mark as the macOS app icon,
// rendered at the seven standard Windows icon sizes as PNG-in-ICO. The web favicons
// and the approved SVG masters stay byte-identical, and the Windows builder must
// source the white-tiled derivative (not the transparent web favicon).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ICON_SOURCE_RELATIVE, WINDOWS_ICON_SIZES, inspectIco } from '../../../scripts/build-windows-portable.mjs';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const BRAND = join(ROOT, 'brand', 'shall-53B');
const DERIVATIVES = join(BRAND, 'derivatives');
const WINDOWS_DIR = join(DERIVATIVES, 'windows');
const ICO_PATH = join(WINDOWS_DIR, 'Shall.ico');
const MAC_ICONSET = join(DERIVATIVES, 'macos', 'Shall.iconset');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

const EXPECTED_SIZES = Object.freeze([16, 24, 32, 48, 64, 128, 256]);
// Windows ICO payloads at sizes shared with the macOS tiled iconset must be the same
// PNG bytes: the white-tile render is literally the macOS w203 rasterisation.
const MACOS_SHARED_PNG = Object.freeze({
  16: 'icon_16x16.png',
  32: 'icon_16x16@2x.png',
  64: 'icon_32x32@2x.png',
  128: 'icon_128x128.png',
  256: 'icon_128x128@2x.png',
});
// Non-Windows derivatives were not part of the white-tile change. Pin the web hashes
// (the transparent favicons remain the browser/PWA icons) and the macOS ICNS.
const UNCHANGED_WEB_SHA256 = Object.freeze({
  'web/apple-touch-icon-180.png': '60acc3f6ebb7a31a5c3a973617469d3b79c10a43cd10ef12b01773e0c6897954',
  'web/favicon-16.png': '1db9b10b3317f6f36ab95c16201227ca79564c17e84c87cbe4fa4dd6ab51e354',
  'web/favicon-32.png': 'fb07393124d2d28e801ae0c3805c2820a87e13da3d97b5b916958adcfdb398a8',
  'web/favicon-48.png': 'fa4ffc273a2abdfc23478d4b5f853592ba2d5bb79a0d4619b5c647e7846346a3',
  'web/favicon.ico': '9e80b9d5920eedb605889d1d2b28c3ed6093058b912873a4c432314d2edae904',
  'web/icon-192.png': '0015e8697420b80482648e3b37d36a0e84e3e12684f07c6d2a0aa0348b6e6b0f',
  'web/icon-512.png': '948b9dcfe9defa0cc5a4997e28c16a65ec44c0273d4351bf030a004660c1f5f8',
  'web/icon-maskable-192.png': 'fa93db532b2190a3c0a49020152b96742e12552ed328bf2bf8031d2ca4d34bd8',
  'web/icon-maskable-512.png': '503bbe9fd2d8452edf5c3b11a2f2839e5c49858be92b3cd58e0e0e37796a7286',
});
const UNCHANGED_MACOS_ICNS = 'd2e0451c260e6c72bdd8d6b84b8c8a2e6830a736ecbc7858a9c2b5735c63484c';

// Minimal PNG decoder for the sips-generated 8-bit non-interlaced RGBA images.
function decodePng(bytes) {
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG signature');
  let off = 8; let width = 0, height = 0, colorType = 0, bitDepth = 0, interlace = 0; const idat = [];
  while (off < bytes.length) {
    const len = bytes.readUInt32BE(off); const type = bytes.toString('ascii', off + 4, off + 8); const data = bytes.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]; interlace = data[12]; }
    if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  assert.equal(bitDepth, 8); assert.equal(colorType, 6); assert.equal(interlace, 0);
  const bpp = 4; const stride = width * bpp; const raw = inflateSync(Buffer.concat(idat));
  assert.equal(raw.length, height * (stride + 1)); const out = Buffer.alloc(height * stride); let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    for (let x = 0; x < stride; x++) {
      const v = raw[pos++]; const left = x >= bpp ? out[y * stride + x - bpp] : 0; const up = y > 0 ? out[(y - 1) * stride + x] : 0; const ul = y > 0 && x >= bpp ? out[(y - 1) * stride + x - bpp] : 0;
      let pred = 0;
      if (filter === 1) pred = left; else if (filter === 2) pred = up; else if (filter === 3) pred = Math.floor((left + up) / 2);
      else if (filter === 4) { const p = left + up - ul; const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - ul); pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : ul; }
      else assert.equal(filter, 0);
      out[y * stride + x] = (v + pred) & 255;
    }
  }
  return { width, height, colorType, data: out };
}

// Read the ICO directory without trusting the builder helper; every entry must be a
// 32-bit PNG-in-ICO image whose embedded PNG width/height match the directory.
function readIcoEntries(bytes) {
  assert.equal(bytes.readUInt16LE(0), 0, 'ICONDIR reserved'); assert.equal(bytes.readUInt16LE(2), 1, 'ICONDIR type=icon');
  const count = bytes.readUInt16LE(4);
  assert.equal(count, EXPECTED_SIZES.length, 'ICO entry count');
  const directoryEnd = 6 + count * 16;
  const entries = []; let expectedOffset = directoryEnd;
  for (let i = 0; i < count; i += 1) {
    const o = 6 + i * 16;
    const width = bytes.readUInt8(o) === 0 ? 256 : bytes.readUInt8(o);
    const height = bytes.readUInt8(o + 1) === 0 ? 256 : bytes.readUInt8(o + 1);
    assert.equal(width, height, `entry ${i} square`); assert.equal(width, EXPECTED_SIZES[i], `entry ${i} ascending size`);
    assert.equal(bytes.readUInt8(o + 2), 0, `entry ${i} colour count`); assert.equal(bytes.readUInt8(o + 3), 0, `entry ${i} reserved`);
    assert.equal(bytes.readUInt16LE(o + 4), 1, `entry ${i} planes`); assert.equal(bytes.readUInt16LE(o + 6), 32, `entry ${i} bit depth`);
    const size = bytes.readUInt32LE(o + 8); const offset = bytes.readUInt32LE(o + 12);
    assert.equal(offset, expectedOffset, `entry ${i} payload is contiguous and starts after the directory`);
    assert.ok(offset + size <= bytes.length, `entry ${i} payload in bounds`);
    const payload = bytes.subarray(offset, offset + size);
    assert.equal(payload.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `entry ${i} PNG-in-ICO signature`);
    assert.equal(payload.readUInt32BE(16), width, `entry ${i} PNG width`); assert.equal(payload.readUInt32BE(20), height, `entry ${i} PNG height`);
    entries.push({ size: width, payload }); expectedOffset += size;
  }
  assert.equal(expectedOffset, bytes.length, 'ICO payloads end exactly at EOF');
  assert.equal(new Set(entries.map((entry) => sha(entry.payload))).size, count, 'each size has distinct PNG bytes');
  return entries;
}

// Signed distance to the rounded-square tile (negative inside, positive outside), in
// pixels: 96/112 of the canvas is tile, inset 8/112 on every side, corner radius 22/112.
function tileSdf(size, px, py) {
  const half = size / 2; const halfTile = (size * 96 / 112) / 2; const radius = size * 22 / 112;
  const qx = Math.abs(px - half) - (halfTile - radius); const qy = Math.abs(py - half) - (halfTile - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

function assertWhiteTiledIcon(decoded, label, expectedSize) {
  const { width: w, height: h, data } = decoded;
  assert.deepEqual({ width: w, height: h }, { width: expectedSize, height: expectedSize }, `${label} dimensions`);
  const at = (x, y) => { const i = (y * w + x) * 4; return [data[i], data[i + 1], data[i + 2], data[i + 3]]; };
  for (const [x, y] of [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]]) assert.equal(at(x, y)[3], 0, `${label} corner (${x},${y}) transparent`);
  for (const [fx, fy] of [[0.5, 0.13], [0.13, 0.5], [0.5, 0.87], [0.87, 0.5]]) {
    assert.deepEqual(at(Math.floor(w * fx), Math.floor(h * fy)), [255, 255, 255, 255], `${label} opaque white tile background at (${fx},${fy})`);
  }
  let whiteOpaque = 0, orange = 0, foreignHue = 0; let topPill = false, bottomPill = false;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, b, a] = at(x, y); const d = tileSdf(w, x + 0.5, y + 0.5);
    if (d > 1.6) assert.equal(a, 0, `${label} pixel (${x},${y}) outside the rounded tile is transparent`);
    if (d < -1.6) assert.equal(a, 255, `${label} pixel (${x},${y}) inside the rounded tile is opaque`);
    if (a === 255 && r === 255 && g === 255 && b === 255) whiteOpaque++;
    if (a === 0) continue;
    if (r > g + 20 && r > 150) orange++;
    if (g > r + 8 || b > r + 8) foreignHue++;
    if (a === 255 && r === 255 && g === 107 && b === 53) topPill = true; // approved #FF6B35
    if (a === 255 && r === 194 && g === 65 && b === 12) bottomPill = true; // approved #C2410C
    if (!(r === 255 && g === 255 && b === 255)) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  }
  assert.equal(at(w >> 1, h >> 1)[3], 255, `${label} centre alpha opaque`);
  assert.ok(whiteOpaque >= w * h * 0.30, `${label} has a substantial opaque white background (${whiteOpaque}/${w * h})`);
  assert.ok(orange >= w * h * 0.05, `${label} keeps visible approved-orange artwork (${orange}/${w * h})`);
  assert.equal(foreignHue, 0, `${label} uses only the approved orange/rust hues blended onto white`);
  assert.ok(topPill && bottomPill, `${label} keeps exact approved #FF6B35 and #C2410C fill pixels`);
  assert.ok(maxX >= minX && maxY >= minY, `${label} artwork present`);
  const cx = (minX + maxX + 1) / 2, cy = (minY + maxY + 1) / 2;
  assert.ok(Math.abs(cx - w / 2) <= 0.75, `${label} artwork horizontally centred (${cx} vs ${w / 2})`);
  assert.ok(Math.abs(cy - h / 2) <= 0.75, `${label} artwork vertically centred (${cy} vs ${h / 2})`);
  assert.ok(maxX - minX + 1 <= w * 0.65 && maxY - minY + 1 <= h * 0.65, `${label} artwork stays inside the tile with a safe margin`);
}

test('manifest records the white-tiled Windows ICO and leaves web and macOS derivatives unchanged', () => {
  const manifest = JSON.parse(readFileSync(join(BRAND, 'manifest.json'), 'utf8'));
  assert.equal(manifest.assetVersion, '53B-1');
  assert.equal(manifest.originals.mark.sha256, 'fc8dbc7c50646b50aa88040dae04c7ad33dbfc5e60d20f8c24afea13a5782351');
  assert.match(manifest.derivatives.windowsIconTreatment, /white rounded-square tile/i);
  assert.match(manifest.derivatives.windowsIconTreatment, /transparent corners/i);
  assert.match(manifest.derivatives.windowsIconTreatment, /PNG-in-ICO/);
  const entry = manifest.derivatives.files['windows/Shall.ico'];
  const bytes = readFileSync(ICO_PATH);
  assert.ok(entry, 'windows/Shall.ico in manifest');
  assert.equal(entry.file, 'windows/Shall.ico'); assert.equal(entry.format, 'ico');
  assert.deepEqual(entry.sizes, EXPECTED_SIZES); assert.equal(entry.background, '#FFFFFF');
  assert.equal(entry.source, 'shall-53B-mark.svg'); assert.equal(entry.bytes, bytes.length); assert.equal(entry.sha256, sha(bytes));
  assert.deepEqual(readdirSync(WINDOWS_DIR), ['Shall.ico']);
  assert.deepEqual(WINDOWS_ICON_SIZES, EXPECTED_SIZES);
  for (const [rel, expected] of Object.entries(UNCHANGED_WEB_SHA256)) {
    assert.equal(manifest.derivatives.files[rel].sha256, expected, `${rel} manifest unchanged`);
    assert.equal(sha(readFileSync(join(DERIVATIVES, rel))), expected, `${rel} bytes unchanged`);
  }
  assert.equal(sha(readFileSync(join(DERIVATIVES, 'macos', 'Shall.icns'))), UNCHANGED_MACOS_ICNS, 'macOS ICNS unchanged');
});

test('Windows ICO has seven PNG-in-ICO sizes; shared sizes equal the macOS white-tiled PNGs', () => {
  const bytes = readFileSync(ICO_PATH);
  const inspected = inspectIco(bytes);
  assert.equal(inspected.ok, true, JSON.stringify(inspected.problems));
  assert.equal(inspected.count, 7); assert.deepEqual(inspected.sizes, EXPECTED_SIZES);
  const entries = readIcoEntries(bytes);
  assert.deepEqual(entries.map((entry) => entry.size), EXPECTED_SIZES);
  for (const { size, payload } of entries) {
    const decoded = decodePng(payload);
    assert.equal(decoded.width, size); assert.equal(decoded.height, size);
    const macName = MACOS_SHARED_PNG[size];
    if (macName) assert.deepEqual(payload, readFileSync(join(MAC_ICONSET, macName)), `${size}px PNG is byte-identical to the macOS w203 tile`);
  }
  // The old transparent favicon must be rejected: it has only 16/32/48 and is not the white tile.
  const webIco = readFileSync(join(DERIVATIVES, 'web', 'favicon.ico'));
  assert.equal(inspectIco(webIco).ok, false);
});

test('all seven Windows ICO sizes are opaque white rounded tiles with transparent corners and centred 53B artwork', () => {
  const entries = readIcoEntries(readFileSync(ICO_PATH));
  for (const { size, payload } of entries) assertWhiteTiledIcon(decodePng(payload), `windows Shall.ico ${size}px`, size);
});

test('Windows builder sources the white-tiled ICO and its manifest/README notes describe it', () => {
  assert.equal(ICON_SOURCE_RELATIVE, 'brand/shall-53B/derivatives/windows/Shall.ico');
  assert.ok(existsSync(join(ROOT, ICON_SOURCE_RELATIVE)));
  const builder = readFileSync(join(ROOT, 'scripts', 'build-windows-portable.mjs'), 'utf8');
  assert.doesNotMatch(builder, /pending from w203/);
  assert.doesNotMatch(builder, /Existing brand favicon\.ico/);
  assert.doesNotMatch(builder, /white-background icon variant/i);
  assert.match(builder, /White rounded-square 53B tile/);
  assert.match(builder, /PNG-in-ICO at 16\/24\/32\/48\/64\/128\/256 px/);
  const readme = readFileSync(join(ROOT, 'packaging', 'windows', 'README.md'), 'utf8');
  assert.match(readme, /white-tiled 53B brand icon/);
  assert.match(readme, /16\/24\/32\/48\/64\/128\/256 px PNG-in-ICO/);
  assert.match(readme, /transparent corners/);
});

test('brand generator --check passes with the Windows ICO included (macOS sips)', { skip: process.platform !== 'darwin' || !existsSync('/usr/bin/sips') }, () => {
  const result = spawnSync(process.execPath, [join(ROOT, 'scripts', 'build-brand-assets.mjs'), '--check'], { cwd: ROOT, encoding: 'utf8', timeout: 180_000 });
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  assert.match(result.stdout, /Checked build produced 21 derivatives/);
  assert.match(result.stdout, /all match manifest\.json/);
});
