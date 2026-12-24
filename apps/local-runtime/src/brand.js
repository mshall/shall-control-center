// Vanthor — brand tokens (spec §17). Ordinary branding changes
// must not require redeployment: values are served via /api/v1/brand and can
// be overridden by data/brand.json at runtime.
import { readFileSync, existsSync, writeFileSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';

// Known old built-in placeholder. Only its hash is kept so the legacy default
// can be safely migrated without keeping active placeholder markup in the app.
const LEGACY_PLACEHOLDER_LOGO_SHA256 = 'be49d3a8a4f45aaab658356ac2cf70540f1bc261ea0fe9bba74b82e705c8cc94';
// Legacy 53B asset routes stay in the brand API for installed-client and route
// compatibility. The Vanthor UI renders the approved inline Collective symbol
// and Custom Futuristic wordmark itself (see logoMotion.js / v3-style.css).
const OFFICIAL_LOGO = Object.freeze({
  version: '53B-1',
  assets: Object.freeze({ logoLight: '/assets/brand/logo-light.svg', logoDark: '/assets/brand/logo-dark.svg', mark: '/assets/brand/mark.svg' }),
  toneMapping: Object.freeze({ logoLight: 'light surface', logoDark: 'dark surface', mark: 'identical in every mode' }),
});
const DEFAULT_BRAND = Object.freeze({
  appName: 'Vanthor',
  organizationName: 'Personal',
  tagline: 'Intelligence. Under Your Command.',
  logo: OFFICIAL_LOGO,
  colors: {
    light: { background: '#F4F3EF', surface: '#DADCE5', primary: '#141614', accent: '#141614', text: '#141614', muted: '#292B32', border: '#DADCE5' },
    dark: { background: '#141614', surface: '#292B32', primary: '#F4F3EF', accent: '#F4F3EF', text: '#F4F3EF', muted: '#DADCE5', border: '#292B32' },
  },
  defaultTheme: 'light',
  typography: { fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Inter, Roboto, sans-serif" },
});
function legacyPlaceholder(value) { return typeof value === 'string' && createHash('sha256').update(value).digest('hex') === LEGACY_PLACEHOLDER_LOGO_SHA256; }

export function loadBrand(dataDir) {
  const overridePath = join(dataDir, 'brand.json');
  if (existsSync(overridePath)) {
    try {
      const raw = readFileSync(overridePath, 'utf8'); const override = JSON.parse(raw);
      if (legacyPlaceholder(override.logoSvg)) {
        const backupPath = join(dataDir, `brand.json.pre-53B-${Date.now()}.bak`);
        writeFileSync(backupPath, raw);
        delete override.logoSvg;
        override.logo = { ...OFFICIAL_LOGO, ...(override.logo || {}), assets: { ...OFFICIAL_LOGO.assets, ...(override.logo?.assets || {}) } };
        const temp = overridePath + '.tmp'; writeFileSync(temp, JSON.stringify(override, null, 2) + '\n'); renameSync(temp, overridePath);
      }
      return { ...DEFAULT_BRAND, ...override, logo: { ...OFFICIAL_LOGO, ...(override.logo || {}), assets: { ...OFFICIAL_LOGO.assets, ...(override.logo?.assets || {}) } }, colors: { ...DEFAULT_BRAND.colors, ...(override.colors || {}) } };
    } catch { /* fall through to defaults — a broken brand file must never break startup */ }
  }
  return DEFAULT_BRAND;
}

/**
 * Machine-local mutable state lives outside the source checkout (and therefore
 * outside iCloud-synced folders). SHALL_DATA_DIR is the explicit override used
 * by tests, operators and isolated restores.
 */
export function resolveDataDir(env = process.env) {
  if (env.SHALL_DATA_DIR) return resolve(env.SHALL_DATA_DIR);
  const home = homedir();
  if (process.platform === 'darwin') return join(home, 'Library', 'Application Support', 'shall-control-center', 'data');
  if (process.platform === 'win32') return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'shall-control-center', 'data');
  return join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'shall-control-center', 'data');
}

export const DATA_DIR = resolveDataDir();
