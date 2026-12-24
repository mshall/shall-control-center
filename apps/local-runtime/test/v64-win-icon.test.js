// VANTHOR Windows icon regression: the bundled Windows shortcut icon is the
// approved brand/vanthor ICO (Obsidian field, ivory symbol), embedded as the
// seven-size PNG-in-ICO by the portable builder. The legacy 53B derivative
// remains on disk as a rollback/legacy fallback and is not overwritten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ICON_SOURCE_RELATIVE, LEGACY_ICON_SOURCE_RELATIVE, WINDOWS_ICON_SIZES, inspectIco,
} from '../../../scripts/build-windows-portable.mjs';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const VANTHOR = join(ROOT, 'brand', 'vanthor');
const ICO_PATH = join(VANTHOR, 'app-icons', 'windows', 'Vanthor.ico');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const EXPECTED_SIZES = Object.freeze([16, 24, 32, 48, 64, 128, 256]);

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

test('manifest records the VANTHOR Windows ICO and the builder sources it (legacy fallback kept)', () => {
  const manifest = JSON.parse(readFileSync(join(VANTHOR, 'manifest.json'), 'utf8'));
  assert.equal(manifest.assetVersion, 'VANTHOR-1');
  const entry = manifest.files['app-icons/windows/Vanthor.ico'];
  assert.ok(entry, 'app-icons/windows/Vanthor.ico in the brand manifest');
  assert.equal(entry.kind, 'ico'); assert.equal(entry.role, 'windows-app-icon'); assert.equal(entry.container, 'PNG-in-ICO');
  assert.deepEqual(entry.sizes, EXPECTED_SIZES);
  const bytes = readFileSync(ICO_PATH);
  assert.equal(entry.bytes, bytes.length); assert.equal(entry.sha256, sha(bytes));
  assert.deepEqual(WINDOWS_ICON_SIZES, EXPECTED_SIZES);

  assert.equal(ICON_SOURCE_RELATIVE, 'brand/vanthor/app-icons/windows/Vanthor.ico');
  assert.equal(LEGACY_ICON_SOURCE_RELATIVE, 'brand/shall-53B/derivatives/windows/Shall.ico');
  assert.ok(existsSync(join(ROOT, ICON_SOURCE_RELATIVE)));
  assert.ok(existsSync(join(ROOT, LEGACY_ICON_SOURCE_RELATIVE)), 'legacy icon stays intact for rollback/compat');
  const builder = readFileSync(join(ROOT, 'scripts', 'build-windows-portable.mjs'), 'utf8');
  assert.ok(builder.includes("export const ICON_SOURCE_RELATIVE = 'brand/vanthor/app-icons/windows/Vanthor.ico';"));
  assert.ok(builder.includes("export const LEGACY_ICON_SOURCE_RELATIVE = 'brand/shall-53B/derivatives/windows/Shall.ico';"));
  assert.match(builder, /file: plan\.iconFile/);
  assert.match(builder, /PNG-in-ICO at 16\/24\/32\/48\/64\/128\/256 px/);
  const readme = readFileSync(join(ROOT, 'packaging', 'windows', 'README.md'), 'utf8');
  assert.match(readme, /`Vanthor\.ico`/);
  assert.doesNotMatch(readme, /white-tiled 53B|Shall Control Center/);
});

test('Vanthor Windows ICO has seven PNG-in-ICO sizes and the transparent web favicon stays separate', () => {
  const bytes = readFileSync(ICO_PATH);
  const inspected = inspectIco(bytes);
  assert.equal(inspected.ok, true, JSON.stringify(inspected.problems));
  assert.equal(inspected.count, 7); assert.deepEqual(inspected.sizes, EXPECTED_SIZES);
  const entries = readIcoEntries(bytes);
  assert.deepEqual(entries.map((entry) => entry.size), EXPECTED_SIZES);
  for (const { size, payload } of entries) {
    const decoded = decodePng(payload);
    assert.equal(decoded.width, size); assert.equal(decoded.height, size);
  }
  const webFavicon = readFileSync(join(VANTHOR, 'favicon', 'favicon.ico'));
  assert.equal(inspectIco(webFavicon).ok, false);
});

test('Vanthor Windows ICO pixels use the approved Obsidian field and ivory artwork', () => {
  const entries = readIcoEntries(readFileSync(ICO_PATH));
  for (const { size, payload } of entries) {
    const { width, height, data } = decodePng(payload);
    assert.equal(width, size); assert.equal(height, size);
    let obsidian = 0, ivory = 0, opaque = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      if (a !== 255) continue;
      opaque += 1;
      if (r === 20 && g === 22 && b === 20) obsidian += 1;
      if (r === 244 && g === 243 && b === 239) ivory += 1;
    }
    assert.ok(opaque > size * size * 0.5, `${size}px: opaque field dominates`);
    assert.ok(obsidian > size * size * 0.25, `${size}px: approved Obsidian #141614 field`);
    assert.ok(ivory > 0, `${size}px: approved ivory #F4F3EF symbol`);
    assert.equal(data[((size >> 1) * size + (size >> 1)) * 4 + 3], 255, `${size}px centre opaque`);
  }
});

test('build-brand-assets --check keeps the VANTHOR macOS app template icon and legacy 53B derivatives', { skip: process.platform !== 'darwin' || !existsSync('/usr/bin/sips') }, () => {
  const result = spawnSync(process.execPath, [join(ROOT, 'scripts', 'build-brand-assets.mjs'), '--check'], { cwd: ROOT, encoding: 'utf8', timeout: 180_000 });
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  assert.match(result.stdout, /Checked build produced 21 derivatives/);
  assert.match(result.stdout, /approved VANTHOR macOS app template/);
});
