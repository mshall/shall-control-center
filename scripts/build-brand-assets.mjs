// Deterministic local icon build from the owner-approved 53B mark.
// macOS sips rasterises SVG wrappers (original mark embedded unchanged) and
// iconutil packages the ICNS; ICO is written as a PNG-in-ICO container in Node.
// Usage: node scripts/build-brand-assets.mjs [--check]
// --check builds into a temp directory and verifies the result matches the committed
// manifest.json hashes and that the macOS app-template ICNS is the approved VANTHOR
// master (no files are written in the repo).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BRAND = join(ROOT, 'brand', 'shall-53B');
const OUT = join(BRAND, 'derivatives');
const MANIFEST = join(BRAND, 'manifest.json');
const CHECK = process.argv.includes('--check');
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');
if (process.platform !== 'darwin' || !existsSync('/usr/bin/sips') || !existsSync('/usr/bin/iconutil')) throw new Error('Brand derivative build needs macOS sips and iconutil (offline, no paid tools).');
const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
for (const [key, asset] of Object.entries(manifest.originals)) {
  const bytes = readFileSync(join(BRAND, asset.fileName));
  if (bytes.length !== asset.bytes || sha(bytes) !== asset.sha256) throw new Error(`Approved ${key} original integrity mismatch: ${asset.fileName}`);
}
const markSvg = readFileSync(join(BRAND, manifest.originals.mark.fileName));
const markText = markSvg.toString('utf8'); const markOpenEnd = markText.indexOf('>', markText.indexOf('<svg')); const markInner = markText.slice(markOpenEnd + 1, markText.lastIndexOf('</svg>')).replace(/<title>[\s\S]*?<\/title>/, '').trim();
if (!markInner) throw new Error('approved mark has no inline vector content');
function wrapper({ size, background = 'transparent', safeZone = false, tile = false }) {
  const box = 112; const width = tile ? 76 : safeZone ? 70 : 92; const height = width * 76 / 88; const x = (box - width) / 2; const y = (box - height) / 2;
  // macOS app icons get a full white rounded-square tile: 8/112 safe margin on every side,
  // 22/112 corner radius, and the approved mark centred inside at 76/112 of the tile's side.
  // The canvas outside the rounded corners stays transparent; the tile fill itself is opaque white.
  const bg = tile ? `<rect x="8" y="8" width="96" height="96" rx="22" fill="#FFFFFF"/>` : background === 'transparent' ? '' : `<rect x="0" y="0" width="${box}" height="${box}" fill="${background}"/>`;
  // sips/ImageIO does not rasterise nested data-URI SVG images (it produces a blank canvas). Inline the vector content of the approved mark with a transform instead; the source masters stay byte-intact.
  const artwork = `<g transform="translate(${x.toFixed(4)} ${y.toFixed(4)}) scale(${(width / 88).toFixed(8)} ${(height / 76).toFixed(8)}) translate(8 6)">${markInner}</g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${box} ${box}" width="${size}" height="${size}">${bg}${artwork}</svg>`;
}
const tmp = mkdtempSync(join(tmpdir(), 'shall-brand-build-'));
const files = {};
try {
  if (!CHECK) mkdirSync(OUT, { recursive: true });
  const generated = new Map();
  const rasterise = (name, options, path) => {
    mkdirSync(dirname(path), { recursive: true });
    const svgPath = join(tmp, `${name.replace(/[\/]/g, '_')}.svg`);
    writeFileSync(svgPath, wrapper(options));
    const res = spawnSync('/usr/bin/sips', ['-s', 'format', 'png', svgPath, '--out', path], { encoding: 'utf8' });
    if (res.status !== 0) throw new Error(`sips failed for ${name}: ${res.stderr}`);
    return path;
  };
  const render = (name, options) => {
    const path = join(CHECK ? tmp : OUT, name);
    rasterise(name, options, path);
    generated.set(name, { file: name, width: options.size, height: options.size, background: options.background ?? 'transparent', source: 'shall-53B-mark.svg', bytes: readFileSync(path).length, sha256: sha(readFileSync(path)) });
    return path;
  };
  // PNG-in-ICO container: ICONDIR + ICONDIRENTRY per image + PNG payloads in order.
  const pngInIco = (pngs) => {
    const header = Buffer.alloc(6); header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
    const entries = Buffer.alloc(16 * pngs.length); let offset = 6 + entries.length;
    pngs.forEach(({ size, data }, i) => {
      const o = i * 16;
      entries.writeUInt8(size >= 256 ? 0 : size, o); entries.writeUInt8(size >= 256 ? 0 : size, o + 1);
      entries.writeUInt8(0, o + 2); entries.writeUInt8(0, o + 3);
      entries.writeUInt16LE(1, o + 4); entries.writeUInt16LE(32, o + 6);
      entries.writeUInt32LE(data.length, o + 8); entries.writeUInt32LE(offset, o + 12);
      offset += data.length;
    });
    return Buffer.concat([header, entries, ...pngs.map((p) => p.data)]);
  };
  for (const size of [16, 32, 48]) render(`web/favicon-${size}.png`, { size, background: 'transparent' });
  render('web/apple-touch-icon-180.png', { size: 180, background: '#F5F1E9', safeZone: true });
  for (const size of [192, 512]) render(`web/icon-${size}.png`, { size, background: 'transparent' });
  for (const size of [192, 512]) render(`web/icon-maskable-${size}.png`, { size, background: '#F5F1E9', safeZone: true });
  // macOS iconset / ICNS: opaque white rounded-square tile with transparent corners; mark colors unchanged.
  const iconSizes = { 'icon_16x16.png': 16, 'icon_16x16@2x.png': 32, 'icon_32x32.png': 32, 'icon_32x32@2x.png': 64, 'icon_128x128.png': 128, 'icon_128x128@2x.png': 256, 'icon_256x256.png': 256, 'icon_256x256@2x.png': 512, 'icon_512x512.png': 512, 'icon_512x512@2x.png': 1024 };
  for (const [name, size] of Object.entries(iconSizes)) render(`macos/Shall.iconset/${name}`, { size, background: '#FFFFFF', tile: true });
  const iconset = join(CHECK ? tmp : OUT, 'macos/Shall.iconset'); const icnsPath = join(CHECK ? tmp : OUT, 'macos/Shall.icns');
  const iv = spawnSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', icnsPath], { encoding: 'utf8' });
  if (iv.status !== 0) throw new Error(`iconutil failed: ${iv.stderr}`);
  const icnsBytes = readFileSync(icnsPath); generated.set('macos/Shall.icns', { file: 'macos/Shall.icns', format: 'icns', background: '#FFFFFF', source: 'shall-53B-mark.svg', bytes: icnsBytes.length, sha256: sha(icnsBytes) });
  // ICO container embedding the approved-size PNGs (PNG-in-ICO is deterministic).
  const pngs = [16, 32, 48].map((size) => ({ size, data: readFileSync(CHECK ? join(tmp, `web/favicon-${size}.png`) : join(OUT, `web/favicon-${size}.png`)) }));
  const ico = pngInIco(pngs); const icoPath = join(CHECK ? tmp : OUT, 'web/favicon.ico'); if (!CHECK) writeFileSync(icoPath, ico);
  generated.set('web/favicon.ico', { file: 'web/favicon.ico', format: 'ico', sizes: [16, 32, 48], source: 'shall-53B-mark.svg', bytes: ico.length, sha256: sha(ico) });
  // Windows shortcut icon: the SAME opaque white rounded-square tile as macOS, rendered
  // at the seven standard Windows icon sizes and assembled as PNG-in-ICO. The web
  // favicons above keep their transparent artwork unchanged.
  const windowsSizes = [16, 24, 32, 48, 64, 128, 256];
  const windowsPngs = windowsSizes.map((size) => ({ size, data: readFileSync(rasterise(`windows-Shall-${size}.png`, { size, background: '#FFFFFF', tile: true }, join(tmp, `windows-Shall-${size}.png`))) }));
  const windowsIco = pngInIco(windowsPngs); const windowsIcoPath = join(CHECK ? tmp : OUT, 'windows/Shall.ico'); mkdirSync(dirname(windowsIcoPath), { recursive: true }); writeFileSync(windowsIcoPath, windowsIco);
  generated.set('windows/Shall.ico', { file: 'windows/Shall.ico', format: 'ico', sizes: windowsSizes, background: '#FFFFFF', source: 'shall-53B-mark.svg', bytes: windowsIco.length, sha256: sha(windowsIco) });
  if (!CHECK) {
    // The macOS app-template ICNS is the approved VANTHOR master
    // (brand/vanthor/app-icons/macos/Vanthor.icns), copied under its stable
    // technical filename. This legacy 53B derivative generator must never
    // overwrite it.
    manifest.derivatives = { ...(manifest.derivatives || {}), markSource: 'shall-53B-mark.svg', generatedBy: 'scripts/build-brand-assets.mjs', toolchain: 'Node + macOS sips + iconutil; PNG-in-ICO assembled in Node', macOSIconTreatment: 'white rounded-square tile (8/112 safe margin, 22/112 corner radius, 76/112 mark width), transparent corners; mark colors unchanged', windowsIconTreatment: 'white rounded-square tile (8/112 safe margin, 22/112 corner radius, 76/112 mark width), transparent corners; PNG-in-ICO at 16/24/32/48/64/128/256 px; mark colors unchanged', files: Object.fromEntries([...generated.entries()].sort(([a], [b]) => a.localeCompare(b))) };
    writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
    console.log(`Built ${generated.size} brand derivatives from ${manifest.originals.mark.fileName} (version ${manifest.assetVersion}).`);
  } else {
    for (const [name, asset] of generated) {
      const recorded = manifest.derivatives?.files?.[name];
      if (!recorded || recorded.bytes !== asset.bytes || recorded.sha256 !== asset.sha256) throw new Error(`Brand derivative out of date: ${name} — run node scripts/build-brand-assets.mjs`);
    }
    const templateIcon = join(ROOT, 'packaging', 'macos', 'Shall Control Center.app', 'Contents', 'Resources', 'Shall.icns');
    const vanthorIcon = join(ROOT, 'brand', 'vanthor', 'app-icons', 'macos', 'Vanthor.icns');
    if (!existsSync(vanthorIcon) || !readFileSync(templateIcon).equals(readFileSync(vanthorIcon))) {
      throw new Error('macOS app-template Shall.icns does not match the approved VANTHOR master brand/vanthor/app-icons/macos/Vanthor.icns');
    }
    console.log(`Checked build produced ${generated.size} derivatives in temporary directory; all match manifest.json and the approved VANTHOR macOS app template.`);
  }
} finally { rmSync(tmp, { recursive: true, force: true }); }
