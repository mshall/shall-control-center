// Owner-approved 53B branding loader: validates manifest hashes before serving
// byte-preserved SVG masters and generated technical derivatives.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');
export const APPROVED_BRAND_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'brand', 'shall-53B');
const ORIGINAL_ROUTES = { 'logo-light.svg': ['/assets/brand/logo-light.svg', 'image/svg+xml; charset=utf-8'], 'logo-dark.svg': ['/assets/brand/logo-dark.svg', 'image/svg+xml; charset=utf-8'], 'mark.svg': ['/assets/brand/mark.svg', 'image/svg+xml; charset=utf-8'] };
const DERIVATIVE_ROUTES = {
  'web/favicon-16.png': ['/assets/brand/favicon-16.png', 'image/png'], 'web/favicon-32.png': ['/assets/brand/favicon-32.png', 'image/png'], 'web/favicon-48.png': ['/assets/brand/favicon-48.png', 'image/png'],
  'web/favicon.ico': ['/assets/brand/favicon.ico', 'image/x-icon'], 'web/apple-touch-icon-180.png': ['/assets/brand/apple-touch-icon-180.png', 'image/png'],
  'web/icon-192.png': ['/assets/brand/icon-192.png', 'image/png'], 'web/icon-512.png': ['/assets/brand/icon-512.png', 'image/png'],
  'web/icon-maskable-192.png': ['/assets/brand/icon-maskable-192.png', 'image/png'], 'web/icon-maskable-512.png': ['/assets/brand/icon-maskable-512.png', 'image/png'],
  'macos/Shall.icns': ['/assets/brand/Shall.icns', 'image/icns'],
};
const COMPAT_ROUTES = {
  '/icon.svg': 'logo-light.svg#mark', '/favicon.ico': 'web/favicon.ico', '/favicon-16.png': 'web/favicon-16.png', '/favicon-32.png': 'web/favicon-32.png', '/favicon-48.png': 'web/favicon-48.png',
  '/apple-touch-icon.png': 'web/apple-touch-icon-180.png', '/apple-touch-icon-180.png': 'web/apple-touch-icon-180.png', '/icon-192.png': 'web/icon-192.png', '/icon-512.png': 'web/icon-512.png',
  '/icon-maskable-192.png': 'web/icon-maskable-192.png', '/icon-maskable-512.png': 'web/icon-maskable-512.png',
};
export function loadBranding(rootDir = APPROVED_BRAND_DIR) {
  const manifestPath = join(rootDir, 'manifest.json'); const manifestBytes = readFileSync(manifestPath); const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.assetVersion !== '53B-1') throw new Error(`Unsupported approved brand asset version: ${manifest.assetVersion}`);
  const assets = new Map();
  for (const [key, asset] of Object.entries(manifest.originals || {})) {
    const file = join(rootDir, asset.fileName); if (!existsSync(file)) throw new Error(`Approved brand original missing: ${asset.fileName}`);
    const bytes = readFileSync(file); if (bytes.length !== asset.bytes || sha(bytes) !== asset.sha256) throw new Error(`Approved brand original changed: ${asset.fileName}`);
    const route = ORIGINAL_ROUTES[asset.fileName.replace(/^shall-53B-/, '')]; if (!route) throw new Error(`Approved brand original has no route mapping: ${asset.fileName}`);
    assets.set(route[0], { file: asset.fileName, bytes, contentType: route[1], original: key });
    if (key === 'mark') assets.set('/icon.svg', { file: asset.fileName, bytes, contentType: 'image/svg+xml; charset=utf-8', original: key });
  }
  for (const [rel, [route, contentType]] of Object.entries(DERIVATIVE_ROUTES)) {
    const file = join(rootDir, 'derivatives', rel); const entry = manifest.derivatives?.files?.[rel];
    if (!existsSync(file)) throw new Error(`Approved brand derivative missing: derivatives/${rel} — run node scripts/build-brand-assets.mjs`);
    const bytes = readFileSync(file);
    if (!entry || entry.bytes !== bytes.length || entry.sha256 !== sha(bytes)) throw new Error(`Brand derivative integrity mismatch: derivatives/${rel} — rebuild with node scripts/build-brand-assets.mjs`);
    assets.set(route, { file: `derivatives/${rel}`, bytes, contentType });
  }
  for (const [route, rel] of Object.entries(COMPAT_ROUTES)) {
    if (rel === 'logo-light.svg#mark') continue;
    const target = [...assets.entries()].find(([r, a]) => a.file === `derivatives/${rel}`); if (target) assets.set(route, { ...target[1], file: target[1].file });
  }
  const componentFile = join(rootDir, 'shall-logo.js'); if (!existsSync(componentFile)) throw new Error('Shared ShallLogo component missing: brand/shall-53B/shall-logo.js'); assets.set('/brand/shall-53B/shall-logo.js', { file: 'shall-logo.js', bytes: readFileSync(componentFile), contentType: 'text/javascript; charset=utf-8' });
  assets.set('/brand/shall-53B/manifest.json', { file: 'manifest.json', bytes: manifestBytes, contentType: 'application/json; charset=utf-8' });
  return { rootDir, manifest, assets, manifestSha256: sha(manifestBytes) };
}
export function brandAssetList(branding) { return [...branding.assets.entries()].map(([route, a]) => ({ route, file: a.file, bytes: a.bytes.length, contentType: a.contentType })); }
