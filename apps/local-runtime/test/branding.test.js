import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, cpSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrand } from '../src/brand.js';
import { loadBranding, APPROVED_BRAND_DIR } from '../src/branding.js';
import { createApp } from '../src/app.js';
import { resolveShallLogo, renderShallLogo, shallLogoCss, SHALL_LOGO_SIZES, SHALL_LOGO_VERSION } from '../../../brand/shall-53B/shall-logo.js';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const BRAND = join(ROOT, 'brand', 'shall-53B');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const LEGACY_LOGO_SVG = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" width=\"40\" height=\"40\" aria-label=\"Shall Control Center logo\"><rect x=\"4\" y=\"4\" width=\"56\" height=\"56\" rx=\"14\" fill=\"#0f172a\"/><path d=\"M20 40 L32 18 L44 40\" fill=\"none\" stroke=\"#38bdf8\" stroke-width=\"5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><circle cx=\"32\" cy=\"44\" r=\"4\" fill=\"#38bdf8\"/></svg>";
const EXPECTED = {
  'shall-53B-logo-light.svg': 'eacf3dca91573805872c40f8c672afcc03fe82f52ee430a917cb133223e00c9b',
  'shall-53B-logo-dark.svg': 'e71aeb8973b675686ce971a21fa6787e58c31e86e37fb61ca3cd23502764db35',
  'shall-53B-mark.svg': 'fc8dbc7c50646b50aa88040dae04c7ad33dbfc5e60d20f8c24afea13a5782351',
};
function pngSize(bytes) { assert.equal(bytes.subarray(0,8).toString('hex'), '89504e470d0a1a0a'); return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }; }

test('approved 53B SVG originals are byte-intact, XML-safe and manifest-consistent', () => {
  const manifest = JSON.parse(readFileSync(join(BRAND, 'manifest.json'), 'utf8')); assert.equal(manifest.assetVersion, '53B-1');
  const files = { logoLight: manifest.originals.logoLight.fileName, logoDark: manifest.originals.logoDark.fileName, mark: manifest.originals.mark.fileName };
  for (const [key, fileName] of Object.entries(files)) {
    const bytes = readFileSync(join(BRAND, fileName)); assert.equal(sha(bytes), EXPECTED[fileName]); const asset = manifest.originals[key];
    assert.equal(bytes.length, asset.bytes); assert.equal(asset.sha256, EXPECTED[fileName]);
    const text = bytes.toString('utf8'); assert.match(text, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.doesNotMatch(text, /<script\b/i); assert.doesNotMatch(text, /\son[a-z]+\s*=/i); assert.doesNotMatch(text, /<(image|foreignObject|animate|set|use|style|text)\b/i); assert.doesNotMatch(text, /(?:xlink:)?href\s*=/i);
    assert.match(text, new RegExp('viewBox="' + asset.viewBox.replace(/ /g, ' ') + '"')); assert.match(text, new RegExp('width="' + (key === 'mark' ? 352 : 952) + '"')); assert.match(text, new RegExp('height="' + (key === 'mark' ? 304 : 304) + '"'));
    assert.match(text, /<metadata><c2pa:manifest>/); assert.match(text, /role="img"/);
  }
  assert.ok(Math.abs(manifest.originals.logoLight.aspectRatio - 238 / 76) < 1e-12); assert.ok(Math.abs(manifest.originals.mark.aspectRatio - 88 / 76) < 1e-12);
  assert.deepEqual(manifest.originals.mark.fonts, []); assert.deepEqual(manifest.originals.logoLight.externalDependencies, []);
});

test('brand.json legacy placeholder migrates with backup; intentional custom fields survive', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-brand-test-')); try {
    const raw = { appName: 'Custom Workspace', organizationName: 'Owner Org', tagline: 'Keep me', logoSvg: LEGACY_LOGO_SVG, colors: { light: { accent: '#123456' } }, customFlag: true };
    writeFileSync(join(dir, 'brand.json'), JSON.stringify(raw, null, 2));
    const brand = loadBrand(dir); assert.equal(brand.appName, 'Custom Workspace'); assert.equal(brand.organizationName, 'Owner Org'); assert.equal(brand.tagline, 'Keep me'); assert.equal(brand.colors.light.accent, '#123456'); assert.equal(brand.customFlag, true);
    assert.equal(brand.logoSvg, undefined); assert.equal(brand.logo.version, SHALL_LOGO_VERSION); assert.equal(brand.logo.assets.mark, '/assets/brand/mark.svg');
    const after = JSON.parse(readFileSync(join(dir, 'brand.json'), 'utf8')); assert.equal(after.logoSvg, undefined); assert.equal(after.appName, 'Custom Workspace');
    const backups = readdirSync(dir).filter((n) => /^brand\.json\.pre-53B-\d+\.bak$/.test(n)); assert.equal(backups.length, 1); assert.match(readFileSync(join(dir, backups[0]), 'utf8'), /Shall Control Center logo/);
    const customDir = mkdtempSync(join(tmpdir(), 'shall-brand-custom-')); try { fsWriteCustom(customDir); const custom = loadBrand(customDir); assert.equal(custom.logoSvg, '<svg xmlns="http://www.w3.org/2000/svg"></svg>'); assert.equal(custom.logo.version, SHALL_LOGO_VERSION); } finally { rmSync(customDir, { recursive: true, force: true }); }
    const defaults = loadBrand(mkdtempSync(join(tmpdir(), 'shall-brand-default-'))); assert.equal(defaults.logoSvg, undefined); assert.equal(defaults.logo.version, SHALL_LOGO_VERSION);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
function fsWriteCustom(dir) { writeFileSync(join(dir, 'brand.json'), JSON.stringify({ logoSvg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' })); }

test('shared ShallLogo resolver switches by actual surface tone/mode without mirroring or altering artwork', () => {
  const light = resolveShallLogo({ variant: 'full', theme: 'light' }); const dark = resolveShallLogo({ variant: 'full', theme: 'dark' });
  assert.equal(light.src, '/assets/brand/logo-light.svg'); assert.equal(dark.src, '/assets/brand/logo-dark.svg');
  for (const theme of ['dark','midnight','high-contrast','navy','forest']) assert.equal(resolveShallLogo({ variant: 'full', theme }).src, '/assets/brand/logo-dark.svg');
  assert.equal(resolveShallLogo({ variant: 'full', theme: 'sand' }).src, '/assets/brand/logo-light.svg');
  assert.equal(resolveShallLogo({ variant: 'full', theme: 'dark', surfaceTone: 'light' }).src, '/assets/brand/logo-light.svg');
  assert.equal(resolveShallLogo({ variant: 'full', theme: 'light', surfaceTone: 'dark' }).src, '/assets/brand/logo-dark.svg');
  for (const args of [{ theme: 'light' }, { theme: 'dark' }, { theme: 'midnight' }, { theme: 'high-contrast' }]) assert.equal(resolveShallLogo({ variant: 'mark', ...args }).src, '/assets/brand/mark.svg');
  assert.equal(resolveShallLogo({ variant: 'auto', compact: true }).kind, 'mark'); assert.equal(resolveShallLogo({ variant: 'auto', compact: false }).kind, 'full');
  assert.equal(SHALL_LOGO_SIZES.sm, 24); assert.equal(SHALL_LOGO_SIZES.md, 30); assert.equal(SHALL_LOGO_SIZES.lg, 48);
  const autoHtml = renderShallLogo({ variant: 'full', theme: 'light', size: 'lg' }); assert.match(autoHtml, /role="img" aria-label="Shall"/); assert.match(autoHtml, /data-logo-tone="light"/); assert.match(autoHtml, /data-logo-tone="dark"/); assert.match(autoHtml, /--shall-logo-height:48px/); assert.doesNotMatch(autoHtml, /<svg/); assert.doesNotMatch(autoHtml, /scaleX\(-1\)|transform:/);
  const compactHtml = renderShallLogo({ variant: 'auto', compact: true, decorative: true }); assert.match(compactHtml, /data-variant="mark"/); assert.match(compactHtml, /aria-hidden="true"/); assert.doesNotMatch(compactHtml, /role="img"/);
  const explicit = renderShallLogo({ variant: 'full', surfaceTone: 'dark', theme: 'light' }); assert.match(explicit, /data-logo-tone="dark"/); assert.doesNotMatch(explicit, /data-logo-tone="light"/);
  assert.match(shallLogoCss(), /data-surface-tone="dark"/); assert.match(shallLogoCss(), /data-theme="high-contrast"/);
});

test('branding routes, derivative dimensions, manifest, packaging and missing-source/mismatch errors are verifiable', async () => {
  const manifest = JSON.parse(readFileSync(join(BRAND, 'manifest.json'), 'utf8')); const branding = loadBranding();
  for (const [route, asset] of branding.assets) assert.ok(asset.bytes.length > 0, route);
  assert.equal(sha(branding.assets.get('/assets/brand/logo-light.svg').bytes), EXPECTED['shall-53B-logo-light.svg']); assert.deepEqual(branding.assets.get('/icon.svg').bytes, readFileSync(join(BRAND, 'shall-53B-mark.svg')));
  const sizes = { 'web/favicon-16.png': [16,16], 'web/favicon-32.png': [32,32], 'web/favicon-48.png': [48,48], 'web/apple-touch-icon-180.png': [180,180], 'web/icon-192.png': [192,192], 'web/icon-512.png': [512,512], 'web/icon-maskable-192.png': [192,192], 'web/icon-maskable-512.png': [512,512], 'macos/Shall.iconset/icon_512x512@2x.png': [1024,1024] };
  for (const [rel, [w,h]] of Object.entries(sizes)) { const s = pngSize(readFileSync(join(BRAND, 'derivatives', rel))); assert.deepEqual(s, { width: w, height: h }, rel); assert.equal(manifest.derivatives.files[rel].sha256, sha(readFileSync(join(BRAND, 'derivatives', rel)))); }
  const ico = readFileSync(join(BRAND, 'derivatives/web/favicon.ico')); assert.equal(ico.readUInt16LE(2), 1); assert.equal(ico.readUInt16LE(4), 3);
  // The packaged template icon is the approved VANTHOR master under its stable
  // technical filename; before w702 lands, the pre-rename derivative is the only source.
  const vanthorIcns = join(ROOT, 'brand', 'vanthor', 'app-icons', 'macos', 'Vanthor.icns');
  const icns = existsSync(vanthorIcns) ? readFileSync(vanthorIcns) : readFileSync(join(BRAND, 'derivatives/macos/Shall.icns')); assert.equal(icns.subarray(0,4).toString(), 'icns');
  const plist = readFileSync(join(ROOT, 'packaging/macos/Shall Control Center.app/Contents/Info.plist'), 'utf8'); assert.match(plist, /<key>CFBundleIconFile<\/key><string>Shall\.icns<\/string>/); assert.deepEqual(readFileSync(join(ROOT, 'packaging/macos/Shall Control Center.app/Contents/Resources/Shall.icns')), icns);
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false }); try {
    const mark = await runtime.app.request('/icon.svg'); assert.match(mark.headers.get('content-type'), /^image\/svg\+xml/); assert.deepEqual(Buffer.from(await mark.arrayBuffer()), readFileSync(join(BRAND, 'shall-53B-mark.svg')));
    const logo = await runtime.app.request('/assets/brand/logo-dark.svg'); assert.deepEqual(Buffer.from(await logo.arrayBuffer()), readFileSync(join(BRAND, 'shall-53B-logo-dark.svg')));
    const png = await runtime.app.request('/assets/brand/icon-512.png'); assert.deepEqual(pngSize(Buffer.from(await png.arrayBuffer())), { width: 512, height: 512 });
    for (const path of ['/', '/classic']) { const html = await (await runtime.app.request(path)).text(); assert.match(html, /data-vanthor-logo="horizontal"/, path); assert.match(html, /viewBox="0 0 320 84"/, path); assert.match(html, /<title>Vanthor<\/title>/, path); assert.doesNotMatch(html, /shall-53B-logo|\/assets\/brand\/logo-light\.svg|M20 40 L32 18|brand\.logoSvg/, path); }
    const brandRes = await (await runtime.app.request('/api/v1/brand')).json(); assert.equal(brandRes.logoSvg, undefined); assert.equal(brandRes.logo.version, SHALL_LOGO_VERSION);
    const manifestRes = await (await runtime.app.request('/manifest.webmanifest')).json(); assert.equal(manifestRes.start_url, '/'); assert.ok(manifestRes.icons.some((i) => i.purpose === 'maskable' && i.sizes === '512x512'));
    const sw = await (await runtime.app.request('/sw.js')).text(); assert.match(sw, /vanthor-shell-v7-brand/); assert.match(sw, /k\.startsWith\('shall-shell-'\)/);
  } finally { runtime.db.close(); }
  const tmp = mkdtempSync(join(tmpdir(), 'shall-brand-missing-')); try { cpSync(BRAND, tmp, { recursive: true }); rmSync(join(tmp, 'shall-53B-mark.svg')); assert.throws(() => loadBranding(tmp), /shall-53B-mark\.svg/); } finally { rmSync(tmp, { recursive: true, force: true }); }
  const tmp2 = mkdtempSync(join(tmpdir(), 'shall-brand-mismatch-')); try { cpSync(BRAND, tmp2, { recursive: true }); const f = join(tmp2, 'derivatives/web/icon-512.png'); writeFileSync(f, Buffer.concat([readFileSync(f), Buffer.from([0])])); assert.throws(() => loadBranding(tmp2), /icon-512\.png/); } finally { rmSync(tmp2, { recursive: true, force: true }); }
});


// Minimal PNG decoder for the sips-generated 8-bit non-interlaced icons: proves
// derivatives contain real visible artwork, not just correct dimensions.
function pngRgba(bytes) {
  let off = 8; let width = 0, height = 0, colorType = 0, bitDepth = 0, interlace = 0; const idat = [];
  while (off < bytes.length) { const len = bytes.readUInt32BE(off); const type = bytes.toString('ascii', off + 4, off + 8); const data = bytes.subarray(off + 8, off + 8 + len); if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]; interlace = data[12]; } if (type === 'IDAT') idat.push(data); off += 12 + len; }
  assert.equal(bitDepth, 8); assert.ok(colorType === 6 || colorType === 2); assert.equal(interlace, 0); const bpp = colorType === 6 ? 4 : 3; const stride = width * bpp; const raw = inflateSync(Buffer.concat(idat)); assert.equal(raw.length, height * (stride + 1)); const out = Buffer.alloc(height * stride); let pos = 0;
  for (let y = 0; y < height; y++) { const filter = raw[pos++]; for (let x = 0; x < stride; x++) { const v = raw[pos++]; const left = x >= bpp ? out[y * stride + x - bpp] : 0; const up = y > 0 ? out[(y - 1) * stride + x] : 0; const ul = y > 0 && x >= bpp ? out[(y - 1) * stride + x - bpp] : 0; let pred = 0; if (filter === 1) pred = left; else if (filter === 2) pred = up; else if (filter === 3) pred = Math.floor((left + up) / 2); else if (filter === 4) { const p = left + up - ul; const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - ul); pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : ul; } else assert.equal(filter, 0); out[y * stride + x] = (v + pred) & 255; } }
  return { width, height, colorType, data: out };
}
test('brand icon derivatives contain visible approved-orange artwork, not blank canvases', () => {
  for (const rel of ['web/icon-192.png', 'web/icon-512.png', 'web/favicon-32.png', 'web/apple-touch-icon-180.png', 'web/icon-maskable-192.png', 'web/icon-maskable-512.png', 'macos/Shall.iconset/icon_256x256.png']) {
    const decoded = pngRgba(readFileSync(join(BRAND, 'derivatives', rel))); const bpp = decoded.colorType === 6 ? 4 : 3; let visible = 0, orange = 0; for (let i = 0; i < decoded.data.length; i += bpp) { const alpha = bpp === 4 ? decoded.data[i + 3] : 255; if (alpha > 0) visible++; if (alpha > 0 && decoded.data[i] > decoded.data[i + 1] + 20 && decoded.data[i] > 150) orange++; }
    assert.ok(visible > decoded.width * decoded.height * 0.05, `${rel} visible pixels`); assert.ok(orange > 20, `${rel} orange artwork pixels`);
  }
});
