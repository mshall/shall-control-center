// Vanthor — legacy 53B mascot motion module (pure exports retained for
// compatibility and tests; the Vanthor shell renders the approved static
// Collective symbol + Custom Futuristic wordmark from the section at the end).
//
// Pure ESM (no Node built-ins, no DOM access at import time, no network/CDN).
// Server shell, browser client and tests can all import this file directly.
// Artwork is only ever taken from the trusted owner-approved 53B SVG masters
// (brand/shall-53B/shall-53B-logo-{light,dark}.svg, shall-53B-mark.svg) or a
// caller-supplied trusted master string. Raw untrusted SVG, user uploads,
// remote URLs and CDNs are never accepted by this module.
//
// The inline component keeps every master shape/colour attribute byte-for-byte
// equivalent and only adds unique id prefixes, reference rewrites, classes and
// data attributes. Motion is implemented entirely with CSS keyframes plus an
// optional, visibility-aware client scheduler for blink/glance events.

export const SHALL_LOGO_MOTION_VERSION = '65.1';

/** Error raised for malformed/unsafe master input or invalid prefixes. */
export class LogoMotionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LogoMotionError';
  }
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const LOGO_MOTION_SETTING_KEY = 'shall.v3.logoMotion';
export const LOGO_MOTION_PREFERENCES = Object.freeze(['system', 'on', 'off']);
export const LOGO_MOTION_DEFAULT_PREFERENCE = 'system';
export const LOGO_MOTION_VARIANTS = Object.freeze(['light', 'dark', 'mark']);
export const LOGO_MOTION_MASTER_FILES = Object.freeze({
  light: 'shall-53B-logo-light.svg',
  dark: 'shall-53B-logo-dark.svg',
  mark: 'shall-53B-mark.svg',
});
export const LOGO_MOTION_VIEWBOXES = Object.freeze({
  light: '-8 -6 238 76',
  dark: '-8 -6 238 76',
  mark: '-8 -6 88 76',
});

/** IDs that must exist in the actual 53B masters (inspected read-only). */
export const LOGO_MOTION_REQUIRED_IDS = Object.freeze({
  common: Object.freeze(['mascot-s', 'pill-top', 'pill-bottom', 'eyes', 'eye-left', 'eye-right', 'pupil-left', 'pupil-right']),
  full: Object.freeze(['hall', 'letter-h', 'letter-a', 'a-stem', 'a-eye', 'a-pupil', 'letter-l1', 'letter-l2']),
});

/**
 * Deterministic timing contract.
 * - breathing: 6.2s loop (range 5–7s), 5.5% vertical + 1.6% horizontal scale
 *   from the mascot's bottom edge. At the brand row's 30px logo height this
 *   lifts the top of the mascot by ~1.13 rendered px (range required 1–2px).
 * - blink: 4000–9000ms between blink starts, each closure 120–180ms.
 * - glance: occasional 900–1600ms pupil dwell every 5200–11000ms.
 */
export const LOGO_MOTION_TIMING = Object.freeze({
  breathDurationSeconds: 6.2,
  breathMinSeconds: 5,
  breathMaxSeconds: 7,
  breathScaleX: 1.016,
  breathScaleY: 1.055,
  blinkMinDelayMs: 4000,
  blinkMaxDelayMs: 9000,
  blinkMinDurationMs: 120,
  blinkMaxDurationMs: 180,
  blinkFallbackDurationMs: 145,
  glanceMinDelayMs: 5200,
  glanceMaxDelayMs: 11000,
  glanceMinDwellMs: 900,
  glanceMaxDwellMs: 1600,
  glanceTransitionMs: 520,
});

/**
 * Pupil glance offsets in SVG user units (CSS px map to viewBox user units).
 * Chosen so that every pupil stays inside its eye for every direction; see
 * the containment test. Both pupils share one root data attribute so movement
 * is always synchronized.
 */
export const LOGO_MOTION_GLANCE = Object.freeze({
  center: Object.freeze([0, 0]),
  left: Object.freeze([-1, 0]),
  right: Object.freeze([0.85, 0]),
  up: Object.freeze([0, -1]),
  down: Object.freeze([0, 1]),
  'up-left': Object.freeze([-0.8, -0.85]),
  'down-left': Object.freeze([-0.8, 0.85]),
  'up-right': Object.freeze([0.65, -0.95]),
  'down-right': Object.freeze([0.65, 0.95]),
});
export const LOGO_MOTION_GLANCE_DIRECTIONS = Object.freeze([
  'left', 'right', 'up', 'down', 'up-left', 'down-left', 'up-right', 'down-right',
]);

const LOGO_ID_PREFIX_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

// ---------------------------------------------------------------------------
// Preference helpers
// ---------------------------------------------------------------------------

export function normalizeLogoMotionPreference(value) {
  return value === 'on' || value === 'off' ? value : 'system';
}

/**
 * Resolve the System / On / Off preference against the OS reduced-motion policy.
 * - system: animate only when prefers-reduced-motion is not `reduce`
 * - on: explicit opt-in, always animate (including when the OS prefers reduce)
 * - off: never animate
 */
export function resolveLogoMotionEffectivePreference(preference, prefersReducedMotion) {
  const pref = normalizeLogoMotionPreference(preference);
  if (pref === 'on') return 'on';
  if (pref === 'off') return 'off';
  return prefersReducedMotion ? 'off' : 'on';
}

export function isLogoMotionEnabled(preference, prefersReducedMotion) {
  return resolveLogoMotionEffectivePreference(preference, prefersReducedMotion) === 'on';
}

/**
 * Deterministic first-paint head script. Reads the stored preference and sets
 * `data-logo-motion` on <html> before styles are applied; the CSS media query
 * remains the no-JS fallback for `prefers-reduced-motion: reduce`.
 */
export function logoMotionHeadScript() {
  return `(function(){try{var k=${JSON.stringify(LOGO_MOTION_SETTING_KEY)};var v=localStorage.getItem(k);if(v!=="on"&&v!=="off")v="system";document.documentElement.setAttribute("data-logo-motion",v);}catch(e){try{document.documentElement.setAttribute("data-logo-motion","system");}catch(_){}}})();`;
}

export function assertLogoMotionIdPrefix(prefix) {
  if (typeof prefix !== 'string' || prefix.length < 3 || prefix.length > 64 || !LOGO_ID_PREFIX_RE.test(prefix)) {
    throw new LogoMotionError(`Invalid logo motion id prefix: ${JSON.stringify(prefix)}`);
  }
  return prefix;
}

/** Build a safe deterministic prefix for a logo slot, e.g. sidebar brand + 1. */
export function makeLogoMotionPrefix(slot = 'logo', sequence = 1) {
  const slug = String(slot).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const clean = slug && /^[a-z]/.test(slug) ? slug : `logo-${slug || 'slot'}`;
  const n = Number.isInteger(sequence) && sequence >= 0 ? sequence : 1;
  const prefix = `shall-lm-${clean}-${n}`;
  return assertLogoMotionIdPrefix(prefix);
}

// ---------------------------------------------------------------------------
// SVG transform
// ---------------------------------------------------------------------------

const ATTRIBUTE_TOKEN_RE = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const UNSAFE_TAG_RE = /<\s*(?:script|foreignobject|iframe|object|embed|style|image|audio|video|canvas|handler|animate|animatetransform|animatemotion|set)\b/i;
const EVENT_ATTRIBUTE_RE = /\son[a-z]+\s*=/i;
const SCRIPT_URI_RE = /(?:javascript|vbscript|data)\s*:/i;
const UNSAFE_MARKUP_RE = /<\s*!doctype|<\s*!entity/i;
const ARIA_IDREF_ATTRIBUTES = new Set([
  'aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns',
  'aria-activedescendant', 'aria-details', 'aria-errormessage', 'aria-flowto',
]);
const MOTION_CLASS_BY_ID = Object.freeze({
  'mascot-s': 'shall-lm-mascot',
  eyes: 'shall-lm-eyes',
  'pupil-left': 'shall-lm-pupil',
  'pupil-right': 'shall-lm-pupil',
  hall: 'shall-lm-wordmark',
});

function escapeAttribute(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function stripEmbeddedMetadata(svg) {
  return svg
    .replace(/<metadata\b[^>]*>[\s\S]*?<\/metadata\s*>/gi, '')
    .replace(/<metadata\b[^>]*\/>/gi, '');
}

function readAttributes(source) {
  const attrs = [];
  ATTRIBUTE_TOKEN_RE.lastIndex = 0;
  let match;
  while ((match = ATTRIBUTE_TOKEN_RE.exec(source))) {
    const hasValue = match[2] !== undefined || match[3] !== undefined || match[4] !== undefined;
    attrs.push({
      name: match[1],
      value: match[2] !== undefined ? match[2] : match[3] !== undefined ? match[3] : match[4] !== undefined ? match[4] : '',
      hasValue,
    });
  }
  return attrs;
}

function serializeAttributes(attrs) {
  return attrs
    .map((a) => (a.hasValue === false ? ` ${a.name}` : ` ${a.name}="${escapeAttribute(a.value)}"`))
    .join('');
}

/**
 * Walk start tags of a trusted SVG string. Non-start-tag markup (closing tags,
 * comments, text) is copied verbatim. The visitor returns the replacement start
 * tag string, or undefined to serialise the (possibly mutated) attributes.
 */
function walkSvgTags(svg, visit) {
  let out = '';
  let i = 0;
  while (i < svg.length) {
    const lt = svg.indexOf('<', i);
    if (lt === -1) { out += svg.slice(i); break; }
    out += svg.slice(i, lt);
    if (svg.startsWith('<!--', lt)) {
      const end = svg.indexOf('-->', lt + 4);
      if (end === -1) throw new LogoMotionError('Unterminated SVG comment');
      out += svg.slice(lt, end + 3);
      i = end + 3;
      continue;
    }
    if (svg.startsWith('<![CDATA[', lt)) {
      const end = svg.indexOf(']]>', lt + 9);
      if (end === -1) throw new LogoMotionError('Unterminated SVG CDATA');
      out += svg.slice(lt, end + 3);
      i = end + 3;
      continue;
    }
    if (svg.startsWith('</', lt) || svg.startsWith('<!', lt) || svg.startsWith('<?', lt)) {
      const end = svg.indexOf('>', lt);
      if (end === -1) throw new LogoMotionError('Unterminated SVG declaration');
      out += svg.slice(lt, end + 1);
      i = end + 1;
      continue;
    }
    let j = lt + 1;
    let quote = '';
    while (j < svg.length) {
      const ch = svg[j];
      if (quote) { if (ch === quote) quote = ''; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
      j += 1;
    }
    if (j >= svg.length) throw new LogoMotionError('Unterminated SVG tag');
    let body = svg.slice(lt + 1, j);
    let selfClosing = false;
    if (/\/\s*$/.test(body)) { selfClosing = true; body = body.replace(/\/\s*$/, ''); }
    const nameMatch = /^([^\s/>]+)/.exec(body);
    if (!nameMatch) throw new LogoMotionError('Malformed SVG start tag');
    const name = nameMatch[1];
    const attrs = readAttributes(body.slice(name.length));
    const replacement = visit(name, attrs, selfClosing);
    out += replacement !== undefined ? replacement : `<${name}${serializeAttributes(attrs)}${selfClosing ? '/>' : '>'}`;
    i = j + 1;
  }
  return out;
}

function validateTrustedMaster(stripped) {
  if (typeof stripped !== 'string' || stripped.length === 0) throw new LogoMotionError('Logo master must be a non-empty string');
  if (stripped.includes('\u0000')) throw new LogoMotionError('Logo master contains NUL bytes');
  if (UNSAFE_MARKUP_RE.test(stripped)) throw new LogoMotionError('Doctype/entity declarations are not allowed in a logo master');
  if (UNSAFE_TAG_RE.test(stripped)) throw new LogoMotionError('Unsafe or animated SVG elements are not allowed in a logo master');
  if (EVENT_ATTRIBUTE_RE.test(stripped)) throw new LogoMotionError('Event handler attributes are not allowed in a logo master');
  if (SCRIPT_URI_RE.test(stripped)) throw new LogoMotionError('Script/data URIs are not allowed in a logo master');
  if (/@import\b/i.test(stripped)) throw new LogoMotionError('@import is not allowed in a logo master');
}

/**
 * Geometry/paint snapshot used to prove the animated component keeps the
 * master shapes unchanged. Identity, class, role, aria-*, data-* and xmlns
 * attributes are ignored; everything else (tags, order, geometry, colours,
 * stroke/fill, viewBox, width/height) is compared exactly.
 */
export function logoGeometrySnapshot(svg) {
  const source = stripEmbeddedMetadata(String(svg ?? ''));
  const rows = [];
  walkSvgTags(source, (name, attrs) => {
    const kept = attrs
      .filter((a) => {
        const n = a.name.toLowerCase();
        return !(n === 'id' || n === 'class' || n === 'role' || n === 'focusable' || n.startsWith('aria-') || n.startsWith('data-') || n.startsWith('xmlns'));
      })
      .map((a) => `${a.name.toLowerCase()}=${JSON.stringify(a.value)}`)
      .sort();
    rows.push(`${name.toLowerCase()} ${kept.join(' ')}`);
    return '';
  });
  const text = source.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  rows.push(`text=${JSON.stringify(text)}`);
  return rows.join('\n');
}

/**
 * Turn a trusted 53B master string into a trusted inline animated SVG.
 *
 * @param {string} masterSvg trusted master markup (brand/shall-53B/*.svg)
 * @param {object} options
 * @param {string} options.idPrefix required unique prefix (see makeLogoMotionPrefix)
 * @param {'light'|'dark'|'mark'} [options.variant='light'] which master this is
 * @param {boolean} [options.decorative=false] add aria-hidden and remove role/aria-label
 * @param {string|null} [options.label=null] override the root aria-label when not decorative
 * @returns {string} sanitized inline SVG markup with prefixed IDs/references
 */
export function renderLogoMotionSvg(masterSvg, options = {}) {
  const { idPrefix, variant = 'light', decorative = false, label = null } = options;
  assertLogoMotionIdPrefix(idPrefix);
  if (!LOGO_MOTION_VARIANTS.includes(variant)) throw new LogoMotionError(`Unsupported logo variant: ${JSON.stringify(variant)}`);

  const stripped = stripEmbeddedMetadata(String(masterSvg ?? ''));
  validateTrustedMaster(stripped);

  // Pass 1: collect IDs and root attributes.
  const ids = new Map();
  let rootAttrs = null;
  let rootSeen = false;
  walkSvgTags(stripped, (name, attrs) => {
    const lowerName = name.toLowerCase();
    if (lowerName === 'svg' && !rootSeen) {
      rootSeen = true;
      rootAttrs = Object.fromEntries(attrs.map((a) => [a.name.toLowerCase(), a.value]));
    }
    const idAttr = attrs.find((a) => a.name.toLowerCase() === 'id');
    if (idAttr) {
      if (!idAttr.value) throw new LogoMotionError('Logo master contains an empty id');
      if (ids.has(idAttr.value)) throw new LogoMotionError(`Duplicate logo master id: ${idAttr.value}`);
      ids.set(idAttr.value, name);
    }
    return '';
  });
  if (!rootSeen) throw new LogoMotionError('Logo master has no <svg> root');
  const viewBox = String(rootAttrs.viewbox || '').trim().replace(/\s+/g, ' ');
  if (viewBox !== LOGO_MOTION_VIEWBOXES[variant]) {
    throw new LogoMotionError(`Logo master viewBox ${JSON.stringify(viewBox)} does not match ${variant} master ${JSON.stringify(LOGO_MOTION_VIEWBOXES[variant])}`);
  }
  for (const required of LOGO_MOTION_REQUIRED_IDS.common) {
    if (!ids.has(required)) throw new LogoMotionError(`Logo master is missing required id: ${required}`);
  }
  if (variant !== 'mark') {
    for (const required of LOGO_MOTION_REQUIRED_IDS.full) {
      if (!ids.has(required)) throw new LogoMotionError(`Logo master is missing required id: ${required}`);
    }
  }

  const prefixId = (id) => `${idPrefix}-${id}`;
  const resolveLocalRef = (id) => {
    if (!ids.has(id)) throw new LogoMotionError(`Unresolved SVG reference #${id}`);
    return prefixId(id);
  };
  const rewriteUrlRefs = (value) => {
    const next = value.replace(/url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/gi, (_m, _quote, id) => `url(#${resolveLocalRef(id)})`);
    if (/url\(/i.test(next.replace(/url\(\s*#[^)]*\)/gi, ''))) throw new LogoMotionError('Only local url(#id) references are allowed in a logo master');
    return next;
  };
  const rewriteIdRefList = (value, attrName) => {
    const tokens = value.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) throw new LogoMotionError(`Empty id reference list in ${attrName}`);
    return tokens.map((id) => resolveLocalRef(id)).join(' ');
  };

  // Pass 2: rewrite ids/references and attach motion classes (never to wordmark parts).
  const output = walkSvgTags(stripped, (name, attrs, selfClosing) => {
    const lowerName = name.toLowerCase();
    const isRoot = lowerName === 'svg';
    const originalId = (attrs.find((a) => a.name.toLowerCase() === 'id') || {}).value || null;
    const nextAttrs = [];
    let sawClass = false;

    for (const attr of attrs) {
      const lowerAttr = attr.name.toLowerCase();
      if (lowerAttr === 'xmlns:c2pa') continue;
      if (lowerAttr.startsWith('on')) throw new LogoMotionError(`Event handler attribute not allowed: ${attr.name}`);

      if (lowerAttr === 'id') {
        if (!ids.has(attr.value)) throw new LogoMotionError(`Unknown id referenced: ${attr.value}`);
        nextAttrs.push({ ...attr, value: prefixId(attr.value) });
        continue;
      }
      if (lowerAttr === 'class') {
        sawClass = true;
        const classes = attr.value.split(/\s+/).filter(Boolean);
        if (isRoot) {
          for (const cls of ['shall-logo-motion', `shall-logo-motion--${variant}`]) if (!classes.includes(cls)) classes.push(cls);
        }
        const motionClass = originalId ? MOTION_CLASS_BY_ID[originalId] : null;
        if (motionClass && !classes.includes(motionClass)) classes.push(motionClass);
        nextAttrs.push({ ...attr, value: classes.join(' ') });
        continue;
      }
      if (lowerAttr === 'href' || lowerAttr === 'xlink:href') {
        const raw = attr.value.trim();
        if (!raw.startsWith('#') || raw.length < 2) throw new LogoMotionError(`Only local #id href references are allowed (${attr.name})`);
        nextAttrs.push({ ...attr, value: `#${resolveLocalRef(raw.slice(1))}` });
        continue;
      }
      if (ARIA_IDREF_ATTRIBUTES.has(lowerAttr)) {
        nextAttrs.push({ ...attr, value: rewriteIdRefList(attr.value, attr.name) });
        continue;
      }
      if (isRoot && lowerAttr === 'role' && decorative) continue;
      if (isRoot && lowerAttr === 'aria-label' && (decorative || label !== null)) continue;
      if (isRoot && lowerAttr === 'aria-hidden' && !decorative) continue;

      let value = attr.value;
      if (/url\(/i.test(value)) value = rewriteUrlRefs(value);
      if (SCRIPT_URI_RE.test(value)) throw new LogoMotionError(`Script/data URI not allowed in attribute ${attr.name}`);
      nextAttrs.push({ ...attr, value });
    }

    if (isRoot) {
      if (!sawClass) nextAttrs.push({ name: 'class', value: `shall-logo-motion shall-logo-motion--${variant}`, hasValue: true });
      if (!nextAttrs.some((a) => a.name.toLowerCase() === 'data-shall-logo-motion')) nextAttrs.push({ name: 'data-shall-logo-motion', value: idPrefix, hasValue: true });
      if (!nextAttrs.some((a) => a.name.toLowerCase() === 'data-logo-motion-variant')) nextAttrs.push({ name: 'data-logo-motion-variant', value: variant, hasValue: true });
      if (decorative) {
        if (!nextAttrs.some((a) => a.name.toLowerCase() === 'aria-hidden')) nextAttrs.push({ name: 'aria-hidden', value: 'true', hasValue: true });
      } else if (label !== null) {
        nextAttrs.push({ name: 'aria-label', value: String(label), hasValue: true });
      }
    } else {
      const motionClass = originalId ? MOTION_CLASS_BY_ID[originalId] : null;
      if (motionClass && !sawClass) nextAttrs.push({ name: 'class', value: motionClass, hasValue: true });
    }

    return `<${name}${serializeAttributes(nextAttrs)}${selfClosing ? '/>' : '>'}`;
  });

  // Pass 3: assert the output has exactly the prefixed ID set and no orphan references.
  const outIds = new Set();
  walkSvgTags(output, (name, attrs) => {
    const idAttr = attrs.find((a) => a.name.toLowerCase() === 'id');
    if (idAttr) {
      if (outIds.has(idAttr.value)) throw new LogoMotionError(`Duplicate prefixed id generated: ${idAttr.value}`);
      outIds.add(idAttr.value);
    }
    return '';
  });
  for (const original of ids.keys()) {
    if (!outIds.has(prefixId(original))) throw new LogoMotionError(`Expected prefixed logo id missing: ${prefixId(original)}`);
  }
  if (outIds.size !== ids.size) throw new LogoMotionError('Logo id count changed during transform');
  return output;
}

/** Deterministic inline CSS for every `.shall-logo-motion` instance on the page. */
export function logoMotionCss() {
  const t = LOGO_MOTION_TIMING;
  const n = (value) => String(Number(Number(value).toFixed(3)));
  const glanceRules = Object.entries(LOGO_MOTION_GLANCE)
    .filter(([direction]) => direction !== 'center')
    .map(([direction, [x, y]]) => `.shall-logo-motion[data-lm-glance="${direction}"] .shall-lm-pupil { transform: translate(${n(x)}px, ${n(y)}px); }`)
    .join('\n');
  return `/* Vanthor legacy 53B mascot motion — deterministic, local-only CSS. */
.shall-logo-motion { display: block; width: auto; height: var(--shall-logo-height, 30px); max-width: 100%; overflow: visible; }
.shall-logo-motion .shall-lm-mascot { transform-box: fill-box; transform-origin: 50% 100%; animation: shall-lm-breathe ${n(t.breathDurationSeconds)}s ease-in-out infinite; }
@keyframes shall-lm-breathe { 0%, 100% { transform: scale(1, 1); } 50% { transform: scale(${n(t.breathScaleX)}, ${n(t.breathScaleY)}); } }
.shall-logo-motion .shall-lm-eyes { transform-box: fill-box; transform-origin: 50% 50%; }
@keyframes shall-lm-blink { 0%, 100% { transform: scaleY(1); } 45%, 55% { transform: scaleY(0.08); } }
.shall-logo-motion[data-lm-blink="true"] .shall-lm-eyes { animation: shall-lm-blink var(--shall-lm-blink-duration, ${n(t.blinkFallbackDurationMs)}ms) ease-in-out 1 both; }
.shall-logo-motion .shall-lm-pupil { transition: transform ${n(t.glanceTransitionMs)}ms cubic-bezier(.22,.61,.36,1); will-change: transform; }
${glanceRules}
.shall-logo-motion[data-lm-paused="true"] .shall-lm-mascot,
.shall-logo-motion[data-lm-paused="true"] .shall-lm-eyes { animation-play-state: paused; }
.shall-logo-motion[data-lm-paused="true"] .shall-lm-pupil { transition: none; }
html[data-logo-motion="off"] .shall-logo-motion .shall-lm-mascot,
html[data-logo-motion="off"] .shall-logo-motion .shall-lm-eyes { animation: none; }
html[data-logo-motion="off"] .shall-logo-motion .shall-lm-pupil { transition: none; transform: none; }
@media (prefers-reduced-motion: reduce) {
  html:not([data-logo-motion="on"]) .shall-logo-motion .shall-lm-mascot,
  html:not([data-logo-motion="on"]) .shall-logo-motion .shall-lm-eyes { animation: none; }
  html:not([data-logo-motion="on"]) .shall-logo-motion .shall-lm-pupil { transition: none; transform: none; }
}
`;
}

/**
 * Existing shell theme buckets (matches brand/shall-53B/shall-logo.js).
 * Used by the optional variant-visibility helper below so the light and dark
 * inline masters can both be present in the DOM while only one is displayed,
 * exactly like the pre-existing <img> logo resolver.
 */
export const LOGO_MOTION_LIGHT_THEMES = Object.freeze(['light', 'sand']);
export const LOGO_MOTION_DARK_THEMES = Object.freeze(['dark', 'midnight', 'high-contrast', 'navy', 'forest']);

/**
 * Optional companion CSS for a shell that renders both full light and full
 * dark masters in the DOM. Hides light/dark variants by default, shows the
 * correct one for the current `html[data-theme]`; the mark variant is untouched.
 */
export function logoMotionVariantCss() {
  const hide = '.shall-logo-motion[data-logo-motion-variant="light"],\n.shall-logo-motion[data-logo-motion-variant="dark"] { display: none; }';
  const lightShow = `${LOGO_MOTION_LIGHT_THEMES.map((theme) => `html[data-theme="${theme}"] .shall-logo-motion[data-logo-motion-variant="light"]`).join(',\n')} { display: block; }`;
  const darkShow = `${LOGO_MOTION_DARK_THEMES.map((theme) => `html[data-theme="${theme}"] .shall-logo-motion[data-logo-motion-variant="dark"]`).join(',\n')} { display: block; }`;
  return `/* Vanthor legacy 53B light/dark variant visibility (mark always visible). */
${hide}
${lightShow}
${darkShow}
`;
}

// ---------------------------------------------------------------------------
// Quick controls: theme / language state helpers
// ---------------------------------------------------------------------------

export const QUICK_CONTROL_STORAGE_KEYS = Object.freeze({
  theme: 'shall.v3.theme',
  locale: 'shall.v3.locale',
  logoMotion: LOGO_MOTION_SETTING_KEY,
});

export const QUICK_THEME_VALUES = Object.freeze(['system', 'light', 'dark']);

export const SUPPORTED_LANGUAGES = Object.freeze([
  Object.freeze({ code: 'en', label: 'English', nativeLabel: 'English', dir: 'ltr' }),
  Object.freeze({ code: 'ar', label: 'العربية', nativeLabel: 'العربية', dir: 'rtl' }),
]);
export const SUPPORTED_LANGUAGE_CODES = Object.freeze(SUPPORTED_LANGUAGES.map((language) => language.code));

const THEME_TEXT = Object.freeze({
  en: Object.freeze({
    group: 'Theme',
    option: Object.freeze({ system: 'System', light: 'Light', dark: 'Dark', midnight: 'Midnight', 'high-contrast': 'High contrast' }),
    accessible: Object.freeze({
      system: 'Theme: System (follows device appearance)',
      light: 'Theme: Light',
      dark: 'Theme: Dark',
      midnight: 'Theme: Midnight',
      'high-contrast': 'Theme: High contrast',
    }),
    cycle: (current, next) => `Theme: ${current}. Activate to switch to ${next}.`,
  }),
  ar: Object.freeze({
    group: 'المظهر',
    option: Object.freeze({ system: 'تلقائي', light: 'فاتح', dark: 'داكن', midnight: 'منتصف الليل', 'high-contrast': 'تباين عالٍ' }),
    accessible: Object.freeze({
      system: 'المظهر: تلقائي (يتبع إعداد الجهاز)',
      light: 'المظهر: فاتح',
      dark: 'المظهر: داكن',
      midnight: 'المظهر: منتصف الليل',
      'high-contrast': 'المظهر: تباين عالٍ',
    }),
    cycle: (current, next) => `المظهر: ${current}. التبديل إلى ${next}.`,
  }),
});

const LANGUAGE_TEXT = Object.freeze({
  en: Object.freeze({
    group: 'Language',
    system: 'System',
    accessible: Object.freeze({
      system: 'Language: System (matches your device language)',
      en: 'Language: English',
      ar: 'Language: العربية (right to left)',
    }),
    cycle: (current, next) => `Language: ${current}. Activate to switch to ${next}.`,
  }),
  ar: Object.freeze({
    group: 'اللغة',
    system: 'لغة النظام',
    accessible: Object.freeze({
      system: 'اللغة: لغة النظام (تتبع لغة الجهاز)',
      en: 'اللغة: English',
      ar: 'اللغة: العربية (من اليمين إلى اليسار)',
    }),
    cycle: (current, next) => `اللغة: ${current}. التبديل إلى ${next}.`,
  }),
});

function localeKey(locale) {
  return locale === 'ar' ? 'ar' : 'en';
}

/** Cycle the quick theme control: System → Light → Dark → System. */
export function cycleThemePreference(current) {
  const index = QUICK_THEME_VALUES.indexOf(current);
  if (index === -1) return 'system';
  return QUICK_THEME_VALUES[(index + 1) % QUICK_THEME_VALUES.length];
}

/**
 * State helper for the sidebar brand-row theme quick control.
 * Returns visible label, accessible label (current + next action), next value
 * for `data-theme-set`, resolved effective theme and option metadata.
 */
export function themeQuickControlState({ preference = 'system', prefersDark = false, locale = 'en' } = {}) {
  const loc = localeKey(locale);
  const text = THEME_TEXT[loc];
  const value = Object.prototype.hasOwnProperty.call(text.option, preference) ? preference : 'system';
  const next = cycleThemePreference(value);
  const label = text.option[value];
  const nextLabel = text.option[next];
  const resolvedTheme = value === 'system' ? (prefersDark ? 'dark' : 'light') : value;
  const ariaLabel = text.cycle(label, nextLabel);
  const options = QUICK_THEME_VALUES.map((option) => ({
    value: option,
    label: text.option[option],
    accessibleLabel: text.accessible[option],
    selected: option === value,
  }));
  return {
    type: 'theme',
    storageKey: QUICK_CONTROL_STORAGE_KEYS.theme,
    preference: value,
    resolvedTheme,
    prefersDark: !!prefersDark,
    next,
    label,
    nextLabel,
    ariaLabel,
    title: `${text.group}: ${label}`,
    options,
    button: {
      text: label,
      ariaLabel,
      title: `${text.group}: ${label}`,
      value: next,
      dataset: { themeSet: next },
    },
  };
}

function normalizeQuickLanguages(languages) {
  const source = Array.isArray(languages) && languages.length ? languages : SUPPORTED_LANGUAGES;
  const out = [];
  for (const entry of source) {
    if (typeof entry === 'string') {
      const known = SUPPORTED_LANGUAGES.find((language) => language.code === entry);
      out.push(known ? { ...known } : { code: entry, label: entry, nativeLabel: entry, dir: 'ltr' });
    } else if (entry && typeof entry.code === 'string' && entry.code) {
      out.push({
        code: entry.code,
        label: entry.label || entry.code,
        nativeLabel: entry.nativeLabel || entry.label || entry.code,
        dir: entry.dir === 'rtl' ? 'rtl' : 'ltr',
      });
    }
  }
  return out.length ? out : SUPPORTED_LANGUAGES.map((language) => ({ ...language }));
}

function browserLanguageMatches(candidates, codes) {
  const list = Array.isArray(candidates) ? candidates : (typeof candidates === 'string' ? [candidates] : []);
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const base = raw.toLowerCase().split(/[-_]/)[0];
    if (codes.includes(base)) return base;
  }
  return null;
}

/**
 * State helper for the sidebar brand-row language quick control.
 * Supports System (resolved from navigator languages), en, ar and any extra
 * languages passed through `languages` (existing languages preserved).
 */
export function languageQuickControlState({
  preference = 'en',
  locale = 'en',
  languages = SUPPORTED_LANGUAGES,
  navigatorLanguages = [],
  includeSystemInCycle = false,
} = {}) {
  const loc = localeKey(locale);
  const text = LANGUAGE_TEXT[loc];
  const list = normalizeQuickLanguages(languages);
  const codes = list.map((language) => language.code);
  const value = preference === 'system' || codes.includes(preference)
    ? preference
    : (codes.includes('en') ? 'en' : codes[0]);
  const resolvedCode = value === 'system'
    ? (browserLanguageMatches(navigatorLanguages, codes) || (codes.includes('en') ? 'en' : codes[0]))
    : value;
  const resolved = list.find((language) => language.code === resolvedCode) || list[0];
  const index = codes.indexOf(resolvedCode);
  const next = codes[(index + 1) % codes.length];
  const nextWithSystem = value === 'system'
    ? codes[0]
    : (index === codes.length - 1 ? 'system' : codes[index + 1]);
  const optionLabel = (code) => (code === 'system' ? text.system : (list.find((language) => language.code === code)?.nativeLabel || code));
  const accessibleFor = (code) => {
    if (code === 'system') return text.accessible.system;
    if (text.accessible[code]) return text.accessible[code];
    const language = list.find((entry) => entry.code === code);
    const dirText = language && language.dir === 'rtl' ? 'right to left' : 'left to right';
    return loc === 'ar' ? `اللغة: ${optionLabel(code)}` : `Language: ${optionLabel(code)} (${dirText})`;
  };
  const currentDisplay = value === 'system' ? `${optionLabel('system')} (${optionLabel(resolvedCode)})` : optionLabel(value);
  const nextDisplay = optionLabel(next);
  const ariaLabel = text.cycle(currentDisplay, nextDisplay);
  const options = [
    { value: 'system', label: optionLabel('system'), accessibleLabel: accessibleFor('system'), dir: 'ltr', selected: value === 'system' },
    ...list.map((language) => ({
      value: language.code,
      label: optionLabel(language.code),
      accessibleLabel: accessibleFor(language.code),
      dir: language.dir,
      selected: value === language.code,
    })),
  ];
  return {
    type: 'language',
    storageKey: QUICK_CONTROL_STORAGE_KEYS.locale,
    preference: value,
    language: resolvedCode,
    dir: resolved.dir,
    next,
    nextWithSystem,
    includeSystemInCycle: !!includeSystemInCycle,
    label: optionLabel(value === 'system' ? 'system' : value),
    currentDisplay,
    nextLabel: nextDisplay,
    ariaLabel,
    title: `${text.group}: ${value === 'system' ? currentDisplay : optionLabel(value)}`,
    options,
    button: {
      text: optionLabel(value === 'system' ? 'system' : value),
      ariaLabel,
      title: `${text.group}: ${value === 'system' ? currentDisplay : optionLabel(value)}`,
      value: next,
      dataset: { localeSet: next },
      lang: resolvedCode,
      dir: resolved.dir,
    },
  };
}

/** Convenience: both brand-row quick control states for one server render. */
export function quickControlState(options = {}) {
  return {
    theme: themeQuickControlState(options.theme && typeof options.theme === 'object'
      ? options.theme
      : { preference: options.themePreference, prefersDark: options.prefersDark, locale: options.locale }),
    language: languageQuickControlState(options.language && typeof options.language === 'object'
      ? options.language
      : {
        preference: options.languagePreference,
        locale: options.locale,
        languages: options.languages,
        navigatorLanguages: options.navigatorLanguages,
        includeSystemInCycle: options.includeSystemInCycle,
      }),
  };
}

const LOGO_MOTION_TEXT = Object.freeze({
  en: Object.freeze({
    label: 'Logo motion',
    description: 'Legacy mascot animation preference. Vanthor uses a static brand mark; your saved choice is preserved.',
    options: Object.freeze([
      Object.freeze({ value: 'system', label: 'System', accessibleLabel: 'Logo motion: System (follows device reduced-motion setting)' }),
      Object.freeze({ value: 'on', label: 'On', accessibleLabel: 'Logo motion: On (always animate, including when the device requests reduced motion)' }),
      Object.freeze({ value: 'off', label: 'Off', accessibleLabel: 'Logo motion: Off (never animate)' }),
    ]),
  }),
  ar: Object.freeze({
    label: 'حركة الشعار',
    description: 'تفضيل حركة التميمة القديمة. يستخدم فانثور علامة تجارية ثابتة؛ يبقى اختيارك المحفوظ كما هو.',
    options: Object.freeze([
      Object.freeze({ value: 'system', label: 'النظام', accessibleLabel: 'حركة الشعار: النظام (يتبع إعداد تقليل الحركة في الجهاز)' }),
      Object.freeze({ value: 'on', label: 'تشغيل', accessibleLabel: 'حركة الشعار: تشغيل (تحريك دائم، حتى عندما يطلب الجهاز تقليل الحركة)' }),
      Object.freeze({ value: 'off', label: 'إيقاف', accessibleLabel: 'حركة الشعار: إيقاف (بلا تحريك)' }),
    ]),
  }),
});

/** State helper for the Settings Logo motion System/On/Off control. */
export function logoMotionSettingState(preference = 'system', locale = 'en') {
  const loc = localeKey(locale);
  const text = LOGO_MOTION_TEXT[loc];
  const value = normalizeLogoMotionPreference(preference);
  return {
    key: LOGO_MOTION_SETTING_KEY,
    value,
    label: text.label,
    description: text.description,
    options: text.options.map((option) => ({ ...option, selected: option.value === value })),
  };
}

// ---------------------------------------------------------------------------
// Client runtime (self-contained; also emitted verbatim by logoMotionClientScript)
// ---------------------------------------------------------------------------

/**
 * Idempotent browser runtime installer. It is self-contained (no references to
 * module scope) so the exact tested function can be serialised into the shell.
 *
 * - reads/creates document.documentElement[data-logo-motion] (system|on|off)
 * - watches for inserted/removed logo roots (navigation, theme/login re-render)
 * - one scheduler per root, one pending timeout per active root
 * - pauses on document hidden and on non-intersecting (display:none) roots
 * - clears timers/listeners/attributes on destroy()
 * - delegates [data-logo-motion-set] clicks to persist & apply the setting
 */
export function installLogoMotion(global) {
  'use strict';
  if (!global || !global.document) return null;
  var GLOBAL_KEY = '__shallLogoMotionRuntime__';
  var VERSION = '65.1';
  var SETTING_KEY = 'shall.v3.logoMotion';
  var existing = global[GLOBAL_KEY];
  if (existing && existing.version === VERSION && typeof existing.refresh === 'function') {
    existing.refresh();
    return existing;
  }
  if (existing && typeof existing.destroy === 'function') {
    try { existing.destroy(); } catch (e) {}
  }

  var doc = global.document;
  var docEl = doc.documentElement;
  var controllers = [];
  var observer = null;
  var mql = null;
  var destroyed = false;

  var BLINK = { minDelay: 4000, maxDelay: 9000, minDuration: 120, maxDuration: 180 };
  var GLANCE = { minDelay: 5200, maxDelay: 11000, minDwell: 900, maxDwell: 1600 };
  var GLANCE_DIRECTIONS = ['left', 'right', 'up', 'down', 'up-left', 'down-left', 'up-right', 'down-right'];

  function now() {
    return (global.Date && typeof global.Date.now === 'function') ? global.Date.now() : Date.now();
  }
  function setT(fn, ms) {
    return (typeof global.setTimeout === 'function' ? global.setTimeout(fn, ms) : setTimeout(fn, ms));
  }
  function clearT(id) {
    if (id == null) return;
    if (typeof global.clearTimeout === 'function') global.clearTimeout(id); else clearTimeout(id);
  }
  function hashSeed(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i += 1) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function makeRandom(seedStr) {
    var a = hashSeed(seedStr);
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function normalizePref(v) { return v === 'on' || v === 'off' ? v : 'system'; }
  function readStored() {
    try { return global.localStorage ? global.localStorage.getItem(SETTING_KEY) : null; } catch (e) { return null; }
  }
  function currentPref() {
    var attr = null;
    try { attr = docEl && typeof docEl.getAttribute === 'function' ? docEl.getAttribute('data-logo-motion') : null; } catch (e) { attr = null; }
    if (attr === 'system' || attr === 'on' || attr === 'off') return attr;
    var stored = normalizePref(readStored());
    try { if (docEl && typeof docEl.setAttribute === 'function') docEl.setAttribute('data-logo-motion', stored); } catch (e) {}
    return stored;
  }
  function getMql() {
    if (mql) return mql;
    if (typeof global.matchMedia === 'function') {
      try { mql = global.matchMedia('(prefers-reduced-motion: reduce)'); } catch (e) { mql = null; }
    }
    return mql;
  }
  function prefersReduced() {
    var q = getMql();
    return !!(q && q.matches);
  }
  function isEnabled() {
    var p = currentPref();
    if (p === 'on') return true;
    if (p === 'off') return false;
    return !prefersReduced();
  }

  function createController(root) {
    var seed = 'shall-logo-motion';
    try { seed = String(root.getAttribute('data-shall-logo-motion') || seed); } catch (e) {}
    var random = makeRandom(seed);
    var queue = [];
    var timerId = null;
    var active = false;
    var destroyedCtrl = false;
    var offscreen = false;
    var intersectionObserver = null;

    function randInt(min, max) { return min + Math.floor(random() * (max - min + 1)); }
    function nextBlinkDelay() { return randInt(BLINK.minDelay, BLINK.maxDelay); }
    function nextBlinkDuration() { return randInt(BLINK.minDuration, BLINK.maxDuration); }
    function nextGlanceDelay() { return randInt(GLANCE.minDelay, GLANCE.maxDelay); }
    function nextGlanceDwell() { return randInt(GLANCE.minDwell, GLANCE.maxDwell); }
    function nextGlanceDirection() { return GLANCE_DIRECTIONS[Math.floor(random() * GLANCE_DIRECTIONS.length)]; }
    function setAttr(name, value) { try { root.setAttribute(name, value); } catch (e) {} }
    function removeAttr(name) { try { root.removeAttribute(name); } catch (e) {} }
    function setStyleVar(name, value) {
      try { if (root.style && typeof root.style.setProperty === 'function') root.style.setProperty(name, value); } catch (e) {}
    }
    function removeStyleVar(name) {
      try { if (root.style && typeof root.style.removeProperty === 'function') root.style.removeProperty(name); } catch (e) {}
    }

    function makeSeedEvents() {
      var t = now();
      var blinkAt = t + nextBlinkDelay();
      var blinkDuration = nextBlinkDuration();
      var glanceAt = t + nextGlanceDelay();
      var glanceDirection = nextGlanceDirection();
      var glanceDwell = nextGlanceDwell();
      queue = [
        { at: blinkAt, type: 'blink-start', duration: blinkDuration },
        { at: glanceAt, type: 'glance-start', direction: glanceDirection, dwell: glanceDwell },
      ];
    }
    function applyEvent(evt) {
      if (evt.type === 'blink-start') {
        setStyleVar('--shall-lm-blink-duration', evt.duration + 'ms');
        setAttr('data-lm-blink', 'true');
        queue.push({ at: evt.at + evt.duration, type: 'blink-end' });
        var nextAt = evt.at + nextBlinkDelay();
        var nextDuration = nextBlinkDuration();
        queue.push({ at: nextAt, type: 'blink-start', duration: nextDuration });
      } else if (evt.type === 'blink-end') {
        removeAttr('data-lm-blink');
      } else if (evt.type === 'glance-start') {
        setAttr('data-lm-glance', evt.direction);
        queue.push({ at: evt.at + evt.dwell, type: 'glance-end' });
        var glanceAt = evt.at + nextGlanceDelay();
        var glanceDirection = nextGlanceDirection();
        var glanceDwell = nextGlanceDwell();
        queue.push({ at: glanceAt, type: 'glance-start', direction: glanceDirection, dwell: glanceDwell });
      } else if (evt.type === 'glance-end') {
        removeAttr('data-lm-glance');
      }
    }
    function scheduleNext() {
      if (destroyedCtrl || !active) return;
      if (timerId != null) { clearT(timerId); timerId = null; }
      if (!queue.length) return;
      var best = 0;
      for (var i = 1; i < queue.length; i += 1) if (queue[i].at < queue[best].at) best = i;
      var wait = queue[best].at - now();
      timerId = setT(function () {
        timerId = null;
        if (destroyedCtrl || !active) return;
        if (root && root.isConnected === false) { destroy(); return; }
        processDue();
      }, wait > 0 ? wait : 0);
    }
    function processDue() {
      if (destroyedCtrl || !active) return;
      var t = now();
      var guard = 0;
      while (guard < 100) {
        guard += 1;
        var index = -1;
        var earliest = Infinity;
        for (var i = 0; i < queue.length; i += 1) {
          if (queue[i].at <= t && queue[i].at < earliest) { earliest = queue[i].at; index = i; }
        }
        if (index < 0) break;
        var evt = queue.splice(index, 1)[0];
        applyEvent(evt);
        if (destroyedCtrl || !active) return;
      }
      scheduleNext();
    }
    function startActive() {
      if (destroyedCtrl) return;
      setAttr('data-lm-paused', 'false');
      makeSeedEvents();
      scheduleNext();
    }
    function stopActive() {
      if (timerId != null) { clearT(timerId); timerId = null; }
      queue = [];
      removeAttr('data-lm-blink');
      removeAttr('data-lm-glance');
      removeStyleVar('--shall-lm-blink-duration');
      if (!destroyedCtrl) setAttr('data-lm-paused', 'true');
    }
    function shouldBeActive() {
      if (destroyedCtrl) return false;
      if (root && root.isConnected === false) return false;
      if (offscreen) return false;
      if (doc && doc.hidden === true) return false;
      if (typeof doc.visibilityState === 'string' && doc.visibilityState === 'hidden') return false;
      // Collapsed/theme-hidden logo roots have no client rects: do not keep timers warm.
      // The IntersectionObserver re-checks when CSS makes the root visible again.
      if (typeof global.IntersectionObserver === 'function' && root && typeof root.getClientRects === 'function') {
        try { if (root.getClientRects().length === 0) return false; } catch (e) {}
      }
      return isEnabled();
    }
    function refresh() {
      if (destroyedCtrl) return;
      var nextActive = shouldBeActive();
      if (nextActive === active) return;
      active = nextActive;
      if (active) startActive(); else stopActive();
    }
    function destroy() {
      if (destroyedCtrl) return;
      destroyedCtrl = true;
      active = false;
      if (timerId != null) { clearT(timerId); timerId = null; }
      if (intersectionObserver) { try { intersectionObserver.disconnect(); } catch (e) {} intersectionObserver = null; }
      queue = [];
      removeAttr('data-lm-paused');
      removeAttr('data-lm-blink');
      removeAttr('data-lm-glance');
      removeStyleVar('--shall-lm-blink-duration');
    }

    if (typeof global.IntersectionObserver === 'function') {
      try {
        intersectionObserver = new global.IntersectionObserver(function (entries) {
          if (!entries || !entries.length) return;
          var entry = entries[entries.length - 1];
          offscreen = entry.isIntersecting === false;
          refresh();
        }, { threshold: 0 });
        intersectionObserver.observe(root);
      } catch (e) { intersectionObserver = null; }
    }

    setAttr('data-lm-paused', 'true');
    refresh();
    return {
      root: root,
      refresh: refresh,
      destroy: destroy,
      isActive: function () { return active; },
      isOffscreen: function () { return offscreen; },
    };
  }

  function findRoots() {
    try {
      var list = doc.querySelectorAll('[data-shall-logo-motion]');
      return list ? Array.prototype.slice.call(list) : [];
    } catch (e) { return []; }
  }
  function reconcile() {
    if (destroyed) return;
    var roots = findRoots();
    var seen = [];
    var i;
    for (i = 0; i < roots.length; i += 1) {
      var root = roots[i];
      seen.push(root);
      var known = false;
      for (var k = 0; k < controllers.length; k += 1) if (controllers[k].root === root) { known = true; break; }
      if (!known) controllers.push(createController(root));
    }
    for (i = controllers.length - 1; i >= 0; i -= 1) {
      var controller = controllers[i];
      var present = seen.indexOf(controller.root) !== -1;
      if (!present || controller.root.isConnected === false) {
        controller.destroy();
        controllers.splice(i, 1);
      }
    }
  }
  function refreshAll() {
    if (destroyed) return;
    for (var i = 0; i < controllers.length; i += 1) controllers[i].refresh();
  }
  function syncButtons(pref) {
    var buttons = [];
    try {
      var list = doc.querySelectorAll('[data-logo-motion-set]');
      buttons = list ? Array.prototype.slice.call(list) : [];
    } catch (e) { buttons = []; }
    for (var i = 0; i < buttons.length; i += 1) {
      var button = buttons[i];
      try {
        if (typeof button.setAttribute === 'function') button.setAttribute('aria-pressed', button.getAttribute('data-logo-motion-set') === pref ? 'true' : 'false');
      } catch (e) {}
    }
  }
  function setPreference(value) {
    var pref = normalizePref(value);
    try { if (global.localStorage) global.localStorage.setItem(SETTING_KEY, pref); } catch (e) {}
    try { if (docEl && typeof docEl.setAttribute === 'function') docEl.setAttribute('data-logo-motion', pref); } catch (e) {}
    if (destroyed) return pref;
    syncButtons(pref);
    refreshAll();
    return pref;
  }
  function onClick(event) {
    var target = event && event.target;
    while (target && target !== doc) {
      if (typeof target.getAttribute === 'function') {
        var v = target.getAttribute('data-logo-motion-set');
        if (v === 'system' || v === 'on' || v === 'off') { setPreference(v); return; }
      }
      target = target.parentElement || null;
    }
  }
  function onVisibility() { if (!destroyed) refreshAll(); }
  function onMotionPreferenceChange() { if (!destroyed) refreshAll(); }
  function onStorage(event) {
    if (!event || event.key !== SETTING_KEY) return;
    var pref = normalizePref(event.newValue);
    try { if (docEl && typeof docEl.setAttribute === 'function') docEl.setAttribute('data-logo-motion', pref); } catch (e) {}
    syncButtons(pref);
    refreshAll();
  }

  var runtime = {
    version: VERSION,
    settingKey: SETTING_KEY,
    refresh: function () { if (destroyed) return; reconcile(); refreshAll(); },
    destroy: function () {
      if (destroyed) return;
      destroyed = true;
      for (var i = 0; i < controllers.length; i += 1) controllers[i].destroy();
      controllers = [];
      if (observer) { try { observer.disconnect(); } catch (e) {} observer = null; }
      try { doc.removeEventListener('visibilitychange', onVisibility); } catch (e) {}
      try { doc.removeEventListener('click', onClick); } catch (e) {}
      try { if (typeof global.removeEventListener === 'function') global.removeEventListener('storage', onStorage); } catch (e) {}
      var q = getMql();
      if (q) {
        try {
          if (typeof q.removeEventListener === 'function') q.removeEventListener('change', onMotionPreferenceChange);
          else if (typeof q.removeListener === 'function') q.removeListener(onMotionPreferenceChange);
        } catch (e) {}
      }
      try { if (global[GLOBAL_KEY] === runtime) delete global[GLOBAL_KEY]; } catch (e) { try { global[GLOBAL_KEY] = null; } catch (e2) {} }
    },
    setPreference: setPreference,
    getPreference: currentPref,
    isEnabled: isEnabled,
    controllerCount: function () { return controllers.length; },
    activeCount: function () {
      var total = 0;
      for (var i = 0; i < controllers.length; i += 1) if (controllers[i].isActive()) total += 1;
      return total;
    },
  };
  try { global[GLOBAL_KEY] = runtime; } catch (e) { return null; }

  currentPref();
  reconcile();
  syncButtons(currentPref());
  try { doc.addEventListener('visibilitychange', onVisibility); } catch (e) {}
  try { doc.addEventListener('click', onClick); } catch (e) {}
  try { if (typeof global.addEventListener === 'function') global.addEventListener('storage', onStorage); } catch (e) {}
  var q = getMql();
  if (q) {
    try {
      if (typeof q.addEventListener === 'function') q.addEventListener('change', onMotionPreferenceChange);
      else if (typeof q.addListener === 'function') q.addListener(onMotionPreferenceChange);
    } catch (e) {}
  }
  if (typeof global.MutationObserver === 'function') {
    try {
      observer = new global.MutationObserver(function () { if (!destroyed) reconcile(); });
      observer.observe(doc.documentElement || doc.body || doc, { childList: true, subtree: true });
    } catch (e) { observer = null; }
  }
  return runtime;
}

/** Deterministic IIFE source that installs the browser runtime on `window`. */
export function logoMotionClientScript() {
  return `(${installLogoMotion.toString()})(typeof window !== 'undefined' ? window : globalThis);\n`;
}

// ---------------------------------------------------------------------------
// Vanthor brand lockups.
//
// The approved Collective symbol and Custom Futuristic wordmark are inlined
// here (self-contained, no runtime dependency on generated asset workbooks).
// Geometry is exact: three rounded rects + a flat-top rounded-bottom fourth
// shape for the symbol, and stroke paths for the wordmark. Both use
// `currentColor` only — no gradients, shadows, filters or outline effects.
// The product shell renders these with the existing theme tokens (see
// v3-style.css); no parallel colour theme is introduced.
// ---------------------------------------------------------------------------

export const VANTHOR_BRAND = Object.freeze({
  name: 'Vanthor',
  nameAr: 'فانثور',
  tagline: 'Intelligence. Under Your Command.',
  logoTagline: 'INTELLIGENCE. UNDER YOUR COMMAND.',
  productLine: 'Vanthor — The Unified AI Operating Platform',
});

export const VANTHOR_PALETTE = Object.freeze({
  obsidian: '#141614',
  warmIvory: '#F4F3EF',
  graphite: '#292B32',
  platinum: '#DADCE5',
});

/**
 * Exact approved geometry. Tests and renderers share these constants so the
 * symbol, wordmark and both lockups can never drift from the directive.
 */
export const VANTHOR_LOGO_GEOMETRY = Object.freeze({
  symbol: Object.freeze({
    viewBox: '0 0 84 84',
    rects: Object.freeze([
      Object.freeze({ x: 2, y: 2 }),
      Object.freeze({ x: 44, y: 2 }),
      Object.freeze({ x: 2, y: 44 }),
    ]),
    rectSize: Object.freeze({ width: 38, height: 38, rx: 19 }),
    path: 'M44 44 H82 V63 A19 19 0 0 1 44 63 Z',
  }),
  wordmark: Object.freeze({
    viewBox: '28 119 214 30',
    strokeWidth: '3.5',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    paths: Object.freeze([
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
    ]),
    rect: Object.freeze({ x: 185, y: 123, width: 19, height: 22, rx: 7 }),
  }),
  horizontal: Object.freeze({
    viewBox: '0 0 320 84',
    wordmarkTransform: 'translate(76 -92)',
  }),
  vertical: Object.freeze({
    viewBox: '0 0 360 200',
    symbolTransform: 'translate(60 0)',
    symbolRects: Object.freeze([
      Object.freeze({ x: 80, y: 22 }),
      Object.freeze({ x: 122, y: 22 }),
      Object.freeze({ x: 80, y: 64 }),
    ]),
    rectSize: Object.freeze({ width: 38, height: 38, rx: 19 }),
    symbolPath: 'M122 64 H160 V83 A19 19 0 0 1 122 83 Z',
    wordmarkTransform: 'translate(45 8)',
    taglineX: 180,
    taglineY: 182,
  }),
});

function escapeVanthorText(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function vanthorClassName(base, extra) {
  const cleaned = typeof extra === 'string' ? extra.replace(/[^A-Za-z0-9 _-]/g, '').trim() : '';
  return cleaned ? `${base} ${cleaned}` : base;
}

function vanthorTitleTag(title, decorative) {
  return decorative ? '' : `<title>${escapeVanthorText(title)}</title>`;
}

function vanthorA11y(title, decorative, kind) {
  if (decorative) return 'aria-hidden="true"';
  return `role="img" aria-label="${escapeVanthorText(title)}" data-vanthor-logo-role="${kind}"`;
}

function vanthorSymbolRects(rects, size) {
  return rects.map((r) => `<rect x="${r.x}" y="${r.y}" width="${size.width}" height="${size.height}" rx="${size.rx}"/>`).join('');
}

function vanthorWordmarkMarks() {
  const w = VANTHOR_LOGO_GEOMETRY.wordmark;
  const r = w.rect;
  return `${w.paths.map((d) => `<path d="${d}"/>`).join('')}<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" rx="${r.rx}"/>`;
}

/**
 * The Collective symbol on its own (84×84). Use the symbol-only form when the
 * rendered mark is small (collapsed rail, mobile header, favicon-like slots).
 */
export function renderVanthorSymbol(options = {}) {
  const title = options.title === undefined ? VANTHOR_BRAND.name : String(options.title);
  const decorative = options.decorative === true;
  const geometry = VANTHOR_LOGO_GEOMETRY.symbol;
  const className = vanthorClassName('vanthor-logo vanthor-logo--symbol', options.className);
  const a11y = vanthorA11y(title, decorative, 'symbol');
  return `<svg xmlns="http://www.w3.org/2000/svg" dir="ltr" viewBox="${geometry.viewBox}" class="${className}" fill="currentColor" ${a11y} focusable="false" data-vanthor-logo="symbol">${vanthorTitleTag(title, decorative)}${vanthorSymbolRects(geometry.rects, geometry.rectSize)}<path d="${geometry.path}"/></svg>`;
}

/** The Custom Futuristic VANTHOR wordmark stroke paths on their own. */
export function renderVanthorWordmark(options = {}) {
  const title = options.title === undefined ? 'VANTHOR' : String(options.title);
  const decorative = options.decorative === true;
  const geometry = VANTHOR_LOGO_GEOMETRY.wordmark;
  const className = vanthorClassName('vanthor-logo vanthor-logo--wordmark', options.className);
  const a11y = vanthorA11y(title, decorative, 'wordmark');
  return `<svg xmlns="http://www.w3.org/2000/svg" dir="ltr" viewBox="${geometry.viewBox}" class="${className}" fill="none" stroke="currentColor" stroke-width="${geometry.strokeWidth}" stroke-linecap="${geometry.strokeLinecap}" stroke-linejoin="${geometry.strokeLinejoin}" ${a11y} focusable="false" data-vanthor-logo="wordmark">${vanthorTitleTag(title, decorative)}${vanthorWordmarkMarks()}</svg>`;
}

/**
 * Approved horizontal (default) or vertical lockup. The vertical lockup carries
 * the official uppercase English logo tagline; it is the only place the
 * tagline appears in artwork. Product copy uses VANTHOR_BRAND.tagline instead.
 */
export function renderVanthorLockup(options = {}) {
  const layout = options.layout === 'vertical' ? 'vertical' : 'horizontal';
  const title = options.title === undefined ? VANTHOR_BRAND.name : String(options.title);
  const decorative = options.decorative === true;
  const className = vanthorClassName(`vanthor-logo vanthor-logo--${layout}`, options.className);
  const a11y = vanthorA11y(title, decorative, layout);
  const w = VANTHOR_LOGO_GEOMETRY.wordmark;
  if (layout === 'vertical') {
    const v = VANTHOR_LOGO_GEOMETRY.vertical;
    const symbol = `<g transform="${v.symbolTransform}" fill="currentColor">${vanthorSymbolRects(v.symbolRects, v.rectSize)}<path d="${v.symbolPath}"/></g>`;
    const word = `<g transform="${v.wordmarkTransform}" fill="none" stroke="currentColor" stroke-width="${w.strokeWidth}" stroke-linecap="${w.strokeLinecap}" stroke-linejoin="${w.strokeLinejoin}">${vanthorWordmarkMarks()}</g>`;
    const tagline = `<text x="${v.taglineX}" y="${v.taglineY}" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="11" font-weight="600" letter-spacing="1.2" fill="currentColor">${VANTHOR_BRAND.logoTagline}</text>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" dir="ltr" viewBox="${v.viewBox}" class="${className}" fill="none" ${a11y} focusable="false" data-vanthor-logo="vertical">${vanthorTitleTag(title, decorative)}${symbol}${word}${tagline}</svg>`;
  }
  const h = VANTHOR_LOGO_GEOMETRY.horizontal;
  const symbol = `<g fill="currentColor">${vanthorSymbolRects(VANTHOR_LOGO_GEOMETRY.symbol.rects, VANTHOR_LOGO_GEOMETRY.symbol.rectSize)}<path d="${VANTHOR_LOGO_GEOMETRY.symbol.path}"/></g>`;
  const word = `<g transform="${h.wordmarkTransform}" fill="none" stroke="currentColor" stroke-width="${w.strokeWidth}" stroke-linecap="${w.strokeLinecap}" stroke-linejoin="${w.strokeLinejoin}">${vanthorWordmarkMarks()}</g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" dir="ltr" viewBox="${h.viewBox}" class="${className}" fill="none" ${a11y} focusable="false" data-vanthor-logo="horizontal">${vanthorTitleTag(title, decorative)}${symbol}${word}</svg>`;
}

/**
 * Deterministic CSS for the brand lockups. Colours always come from
 * `currentColor` / existing theme tokens — never fixed palette hex here.
 */
export function vanthorBrandCss() {
  return `/* Vanthor brand lockups — currentColor only; no gradients or shadows. */
.vanthor-logo { display: block; width: auto; max-width: 100%; color: currentColor; flex: 0 0 auto; overflow: visible; direction: ltr; }
.brand-wordmark .vanthor-logo--horizontal { height: 34px; width: auto; max-width: 100%; }
.brand-compact .vanthor-logo--symbol { height: 28px; width: 28px; }
.topbar-mobile-logo .vanthor-logo--symbol { height: 28px; width: 28px; }
.welcome-mark .vanthor-logo--symbol { height: 56px; width: 56px; }
.auth-mark .vanthor-logo--symbol { height: 44px; width: 44px; }
.settings-view-inner .view-title-row .vanthor-logo--horizontal { height: 30px; }
.vanthor-tagline { margin: 3px 0 0; color: var(--muted); font-size: 12px; letter-spacing: .02em; }
.settings-view-inner .vanthor-tagline { margin-top: 6px; }
@media (max-width: 420px) { .brand-wordmark .vanthor-logo--horizontal { height: 28px; } }
@media (prefers-reduced-motion: reduce) { .vanthor-logo { animation: none !important; transition: none !important; } }
`;
}
