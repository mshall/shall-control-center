// Vanthor — brand tokens (spec §17). Ordinary branding changes
// must not require redeployment: values are served via /api/v1/brand and can
// be overridden by data/brand.json at runtime.
import { readFileSync, existsSync, writeFileSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { COLOR_PALETTES } from '../../../packages/shall-product/src/designSystemTokens.js';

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
  // P0-BRAND-TOKENS: derive the /api/v1/brand colours from the canonical runtime
  // palette instead of keeping another literal copy. The legacy `border` field
  // keeps its prior value (the surface colour) for existing brand API consumers.
  colors: {
    light: { background: COLOR_PALETTES.light.bg, surface: COLOR_PALETTES.light.surface, primary: COLOR_PALETTES.light.accent, accent: COLOR_PALETTES.light.accent, text: COLOR_PALETTES.light.text, muted: COLOR_PALETTES.light.muted, border: COLOR_PALETTES.light.surface },
    dark: { background: COLOR_PALETTES.dark.bg, surface: COLOR_PALETTES.dark.surface, primary: COLOR_PALETTES.dark.accent, accent: COLOR_PALETTES.dark.accent, text: COLOR_PALETTES.dark.text, muted: COLOR_PALETTES.dark.muted, border: COLOR_PALETTES.dark.surface },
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
