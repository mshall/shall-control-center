// Shall shared logo resolver/renderer (owner-approved 53B artwork).
// Browser + server safe: pure ESM, no DOM or Node APIs. All artwork is served
// from local byte-preserved SVG assets; the component never injects SVG text.
export const SHALL_LOGO_VERSION = '53B-1';
export const SHALL_LOGO_ALT = 'Shall';
export const SHALL_LOGO_SIZES = Object.freeze({ sm: 24, md: 30, lg: 48, welcome: 48 });
export const SHALL_LOGO_ASSETS = Object.freeze({
  logoLight: Object.freeze({ key: 'logoLight', src: '/assets/brand/logo-light.svg', width: 238, height: 76, intrinsicWidth: 952, intrinsicHeight: 304, tone: 'light' }),
  logoDark: Object.freeze({ key: 'logoDark', src: '/assets/brand/logo-dark.svg', width: 238, height: 76, intrinsicWidth: 952, intrinsicHeight: 304, tone: 'dark' }),
  mark: Object.freeze({ key: 'mark', src: '/assets/brand/mark.svg', width: 88, height: 76, intrinsicWidth: 352, intrinsicHeight: 304, tone: 'any' }),
});
const DARK_THEMES = new Set(['dark', 'midnight', 'high-contrast', 'navy', 'forest']);
export function logoSurfaceTone({ theme = 'light', surfaceTone = 'auto' } = {}) {
  if (surfaceTone === 'light' || surfaceTone === 'dark') return surfaceTone;
  return DARK_THEMES.has(theme) ? 'dark' : 'light';
}
export function resolveShallLogo({ variant = 'auto', surfaceTone = 'auto', theme = 'light', compact = false, customAssets = null } = {}) {
  const kind = variant === 'auto' ? (compact ? 'mark' : 'full') : (variant === 'mark' ? 'mark' : 'full');
  const tone = kind === 'mark' ? 'any' : logoSurfaceTone({ theme, surfaceTone });
  const base = kind === 'mark' ? SHALL_LOGO_ASSETS.mark : (tone === 'dark' ? SHALL_LOGO_ASSETS.logoDark : SHALL_LOGO_ASSETS.logoLight);
  const override = customAssets && typeof customAssets === 'object' ? customAssets : null;
  const customSrc = override && typeof override[base.key] === 'string' && override[base.key].startsWith('/') && !override[base.key].startsWith('//') ? override[base.key] : null;
  return { version: SHALL_LOGO_VERSION, kind, tone, src: customSrc || base.src, width: base.width, height: base.height, alt: SHALL_LOGO_ALT };
}
function esc(value) { return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])); }
export function shallLogoCss() {
  return `
.shall-logo { display: inline-flex; align-items: center; flex: 0 0 auto; max-width: 100%; min-width: 0; height: var(--shall-logo-height, 30px); line-height: 0; }
.shall-logo .shall-logo-img { display: none; height: 100%; width: auto; max-width: 100%; object-fit: contain; user-select: none; -webkit-user-drag: none; }
.shall-logo[data-variant="mark"] .shall-logo-img[data-logo-tone="any"] { display: block; }
.shall-logo[data-surface-tone="light"] .shall-logo-img[data-logo-tone="light"] { display: block; }
.shall-logo[data-surface-tone="dark"] .shall-logo-img[data-logo-tone="dark"] { display: block; }
html[data-theme="light"] .shall-logo[data-surface-tone="auto"] .shall-logo-img[data-logo-tone="light"],
html[data-theme="sand"] .shall-logo[data-surface-tone="auto"] .shall-logo-img[data-logo-tone="light"] { display: block; }
html[data-theme="dark"] .shall-logo[data-surface-tone="auto"] .shall-logo-img[data-logo-tone="dark"],
html[data-theme="midnight"] .shall-logo[data-surface-tone="auto"] .shall-logo-img[data-logo-tone="dark"],
html[data-theme="high-contrast"] .shall-logo[data-surface-tone="auto"] .shall-logo-img[data-logo-tone="dark"],
html[data-theme="navy"] .shall-logo[data-surface-tone="auto"] .shall-logo-img[data-logo-tone="dark"],
html[data-theme="forest"] .shall-logo[data-surface-tone="auto"] .shall-logo-img[data-logo-tone="dark"] { display: block; }
`;
}
export function renderShallLogo({ variant = 'auto', surfaceTone = 'auto', theme = 'light', compact = false, size = 'md', height = null, decorative = false, label = SHALL_LOGO_ALT, className = '', customAssets = null } = {}) {
  const resolvedHeight = height ?? (typeof size === 'number' ? size : (SHALL_LOGO_SIZES[size] ?? SHALL_LOGO_SIZES.md));
  const kind = variant === 'auto' ? (compact ? 'mark' : 'full') : (variant === 'mark' ? 'mark' : 'full');
  const resolved = resolveShallLogo({ variant: kind, surfaceTone, theme, compact, customAssets });
  const classes = `shall-logo shall-logo--${kind}${className ? ' ' + className : ''}`;
  const style = `--shall-logo-height:${Math.max(1, Number(resolvedHeight) || 30)}px`;
  const common = `class="shall-logo-img" width="${resolved.width}" height="${resolved.height}" alt="" aria-hidden="true" decoding="async" draggable="false"`;
  let imgs = '';
  if (kind === 'mark') imgs = `<img ${common} data-logo-tone="any" src="${esc(resolved.src)}" />`;
  else if (surfaceTone === 'light' || surfaceTone === 'dark') imgs = `<img ${common} data-logo-tone="${surfaceTone}" src="${esc(resolved.src)}" />`;
  else {
    const light = resolveShallLogo({ variant: 'full', surfaceTone: 'light', customAssets }).src;
    const dark = resolveShallLogo({ variant: 'full', surfaceTone: 'dark', customAssets }).src;
    imgs = `<img ${common} data-logo-tone="light" src="${esc(light)}" /><img ${common} data-logo-tone="dark" src="${esc(dark)}" />`;
  }
  const a11y = decorative ? 'aria-hidden="true"' : `role="img" aria-label="${esc(label)}"`;
  return `<span class="${classes}" data-shall-logo data-variant="${kind}" data-surface-tone="${esc(surfaceTone)}" style="${style}" dir="ltr" ${a11y}>${imgs}</span>`;
}
