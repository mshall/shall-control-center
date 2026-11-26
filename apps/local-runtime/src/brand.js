// Shall Control Center — brand tokens (spec §17). Ordinary branding changes
// must not require redeployment: values are served via /api/v1/brand and can
// be overridden by data/brand.json at runtime.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_BRAND = Object.freeze({
  appName: 'Shall Control Center',
  organizationName: 'Personal',
  tagline: 'Personal AI Engineering Operating System',
  logoSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="40" height="40" aria-label="Shall Control Center logo"><rect x="4" y="4" width="56" height="56" rx="14" fill="#0f172a"/><path d="M20 40 L32 18 L44 40" fill="none" stroke="#38bdf8" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="32" cy="44" r="4" fill="#38bdf8"/></svg>`,
  colors: {
    light: { background: '#ffffff', surface: '#f8fafc', primary: '#0f172a', accent: '#0284c7', text: '#0f172a', muted: '#64748b', border: '#e2e8f0' },
    dark: { background: '#0b1220', surface: '#111a2c', primary: '#e2e8f0', accent: '#38bdf8', text: '#e2e8f0', muted: '#94a3b8', border: '#1e293b' },
  },
  defaultTheme: 'light',
  typography: { fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Inter, Roboto, sans-serif" },
});

export function loadBrand(dataDir) {
  const overridePath = join(dataDir, 'brand.json');
  if (existsSync(overridePath)) {
    try {
      const override = JSON.parse(readFileSync(overridePath, 'utf8'));
      return { ...DEFAULT_BRAND, ...override, colors: { ...DEFAULT_BRAND.colors, ...(override.colors || {}) } };
    } catch { /* fall through to defaults — a broken brand file must never break startup */ }
  }
  return DEFAULT_BRAND;
}

export const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data');
