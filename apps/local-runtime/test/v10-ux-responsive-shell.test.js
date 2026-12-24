// V10 UX-RESPONSIVE-SHELL — deterministic CSS / shell contract for phone
// layouts (360/390), 200% zoom reflow (640×400, 320 CSS px minimum), light/dark
// themes, Arabic RTL, reduced motion, keyboard focus and the blue/green/red/
// grey/orange status tokens.
//
// The default run is static, hermetic and fast (no browser, no server, no
// network, no credentials). An opt-in static-fixture Chromium pass is gated on
// SHALL_V10_UX_RESPONSIVE_BROWSER=1 (playwright-core from SHALL_PLAYWRIGHT_CORE_PATH).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { renderV3Shell } from '../src/v3-shell.js';

const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const SHELL = readFileSync(new URL('../src/v3-shell.js', import.meta.url), 'utf8');
const BEGIN = '/* ===== BEGIN GENERATED design-token bridge (designTokenCss.js from DESIGN_TOKENS; SW-394/SW-406) — DO NOT EDIT BY HAND ===== */';
const END = '/* ===== END GENERATED design-token bridge (regenerate from designTokenCss.js; drift test: v10-p101-token-integration.test.js) ===== */';
const UX_MARKER = 'V10 UX-RESPONSIVE-SHELL — phone reflow';
const uxStart = CSS.indexOf(UX_MARKER);
const uxCss = CSS.slice(CSS.lastIndexOf('/* =====', uxStart));
const uxCssNoComments = uxCss.replace(/\/\*[\s\S]*?\*\//g, '');

const htmlEnLight = renderV3Shell({ locale: 'en', theme: 'light' });
const htmlArDark = renderV3Shell({ locale: 'ar', theme: 'dark' });

function luminance(hex) {
  const clean = hex.replace('#', '');
  const rgb = [0, 2, 4].map((offset) => parseInt(clean.slice(offset, offset + 2), 16));
  const channel = (value) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}
function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function statusTokens(startIndex, endIndex) {
  const slice = CSS.slice(startIndex, endIndex);
  const tokens = {};
  for (const match of slice.matchAll(/--shall-status-([a-z-]+)-(foreground|background|border):\s*(#[0-9a-fA-F]{6});/g)) {
    tokens[match[1]] ??= {};
    tokens[match[1]][match[2]] = match[3];
  }
  return tokens;
}

test('UX responsive shell: additive block sits after the untouched generated token bridge with tokens only', () => {
  assert.equal(CSS.split(BEGIN).length, 2, 'exactly one generated bridge BEGIN');
  assert.equal(CSS.split(END).length, 2, 'exactly one generated bridge END');
  assert.ok(uxStart > CSS.indexOf(END), 'UX additions live outside/after the generated bridge');
  assert.ok(uxCss.length > 1500, 'UX responsive block present');

  // Never add fixed colours or new custom properties: the P1-01 audit pins the
  // raw-hex count (143) and custom-property count (166) exactly.
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(uxCssNoComments), false, 'no raw hex colours in the UX block');
  assert.equal(/--[\w-]+\s*:/i.test(uxCssNoComments), false, 'no new custom-property definitions in the UX block');
  // The additions introduce no motion that reduced-motion would have to undo.
  assert.equal(/\b(?:animation|transition|@keyframes)\s*:/i.test(uxCssNoComments), false, 'no animation/transition declarations added');
  // Logical properties only: Arabic RTL needs no physical left/right overrides.
  assert.equal(/(?:^|[;{])\s*(?:left|right)\s*:|-(?:left|right)\s*:/i.test(uxCssNoComments), false, 'logical properties only (no left/right physical sides)');
});

test('UX responsive shell: long titles wrap and never add fixed heights to layout containers', () => {
  assert.ok(uxCss.includes('.topbar-title { min-width: 0; }'), 'title track can shrink');
  assert.ok(uxCss.includes('.topbar-title h1 { min-width: 0; overflow-wrap: anywhere; }'), 'long titles wrap');
  assert.match(uxCss, /@media \(max-width: 980px\) \{\s*\/\* Wrap long view titles[\s\S]*?\.topbar h1 \{ display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; max-height: 2\.24em; white-space: normal; overflow: hidden; text-overflow: ellipsis; overflow-wrap: anywhere; line-height: 1\.12; \}/, 'two-line clamped title at phone/zoom widths');

  for (const selector of ['.v3-app', '.main', '.topbar', '.view', '.composer-wrap', '.composer', '.composer-bar']) {
    const rule = uxCssNoComments.match(new RegExp(`${selector.replaceAll('.', '\\.')}\\s*\\{([^}]*)\\}`));
    if (rule) assert.equal(/(?:^|;)\s*(?:height|max-height)\s*:/.test(rule[1]), false, `${selector} must not gain a fixed height`);
  }
  const onlyFixedHeights = [...uxCssNoComments.matchAll(/height:\s*44px/g)].length;
  assert.ok(onlyFixedHeights >= 3, '44px touch sizes are explicit, layout is not fixed-height');
});

test('UX responsive shell: compact phone composer, 320 CSS px reflow and 200% zoom spacing', () => {
  assert.ok(uxCss.includes('.view { padding-bottom: var(--shall-space-4); }'), 'mobile scroll-end padding is compact (was 88px)');
  assert.ok(uxCss.includes('.composer-wrap { padding-top: var(--shall-space-1); padding-inline: var(--shall-space-2); }'), 'composer wrap padding is compact and logical');
  assert.ok(uxCss.includes('.composer { padding-block: var(--shall-space-2); padding-inline: var(--shall-space-3); }'), 'composer padding is compact and logical');
  assert.ok(uxCss.includes('.composer-bar { gap: var(--shall-space-1); }'), 'composer bar gap is compact');
  assert.ok(uxCss.includes('.composer-left { gap: 2px; }'), 'composer control gap is compact');
  assert.ok(uxCss.includes('@media (max-width: 420px) {\n  .topbar-controls { gap: 3px; }\n  .topbar-controls #v3-project-select { max-width: 84px; }\n}'), 'extra-narrow topbar rule');

  assert.ok(!/\.composer\s*\{[^}]*padding:\s*var\(--shall-space-3\) var\(--shall-space-3\) var\(--shall-space-2\) var\(--shall-space-4\)/.test(uxCssNoComments), 'old wide composer padding not reintroduced');
  assert.ok(CSS.includes('.composer-left #v3-model { display: none; }'), 'model select stays hidden at <=520px');
  assert.ok(uxCssNoComments.includes('.composer .plain-select { min-height: 40px; }'), 'selects remain touchable without adding width');
});

test('UX responsive shell: keyboard focus is restored on outline-resetting inputs and touch targets reach 44px', () => {
  assert.ok(CSS.includes('.composer textarea { width: 100%; border: 0; outline: 0;'), 'baseline sets outline 0 on the composer');
  assert.ok(uxCss.includes('.composer textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--shall-radius-sm); }'), 'composer focus-visible ring');
  assert.ok(uxCss.includes('.palette-input-row input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--shall-radius-sm); }'), 'palette focus-visible ring');
  for (const rule of [
    '.icon-btn { min-width: 44px; min-height: 44px; height: 44px; }',
    '.send-btn { width: 44px; height: 44px; min-width: 44px; min-height: 44px; }',
    '.bottom-nav button { min-height: 44px; }',
    '.new-chat, .side-search, .side-nav button, .primary-tab, .side-help-open, .side-help-entry, .project-item, .conversation-item { min-height: 44px; }',
    'button.icon-btn.brand-quick { flex: 0 0 44px; min-width: 44px; min-height: 44px; width: 44px; height: 44px; }',
  ]) assert.ok(uxCss.includes(rule), `touch rule present: ${rule}`);
  assert.ok(CSS.includes('--shall-touch-minimum: 24px;'), '24px WCAG 2.2 AA minimum token remains the floor');
});

test('UX responsive shell: status labels may wrap at phone widths while semantic tokens stay accessible', () => {
  for (const state of ['in_progress', 'done', 'blocked', 'pending', 'needs_action', 'paused', 'failed', 'cancelled', 'verifying']) {
    const token = state.replaceAll('_', '-');
    const rule = new RegExp(`\\.st-${state} \\{[^}]*background: var\\(--shall-status-${token}-background\\)[^}]*color: var\\(--shall-status-${token}-foreground\\)[^}]*border-color: var\\(--shall-status-${token}-border\\)[^}]*\\}`);
    assert.match(CSS, rule, `.st-${state} consumes the generated token trio`);
  }
  for (const [icon, glyph] of [['progress', '◔'], ['check', '✓'], ['block', '⊘'], ['clock', '◷'], ['alert', '!']]) {
    assert.ok(CSS.includes(`.status-icon[data-icon="${icon}"]::before { content: "${glyph}"; }`), `non-colour cue ${icon} glyph exists`);
  }
  assert.ok(CSS.includes('.status-icon { display: inline-flex; align-items: center; justify-content: center; inline-size: 1em; block-size: 1em; font-size: .95em; line-height: 1; font-weight: 700; flex: none; }'), 'status icon is a real DOM glyph, not colour alone');
  assert.ok(uxCss.includes('.status, .badge { max-width: 100%; white-space: normal; }'), 'long labels wrap inside cards on mobile');
  assert.ok(uxCss.includes('.status { line-height: 1.3; }'), 'wrapped status labels keep readable line height');

  for (const [slug, tone] of [['in-progress', 'light-blue'], ['done', 'green'], ['blocked', 'red'], ['pending', 'grey'], ['needs-action', 'orange']]) {
    assert.ok(CSS.includes(`--shall-status-${slug}-tone: ${tone};`), `${slug} keeps the ${tone} semantic tone`);
  }
  const lightStart = CSS.indexOf('\n:root {');
  const darkStart = CSS.indexOf(':root[data-theme="dark"] {', lightStart);
  const darkEnd = CSS.indexOf('\n}', darkStart);
  assert.ok(lightStart >= 0 && darkStart > lightStart && darkEnd > darkStart);
  for (const [name, tokens] of [['light', statusTokens(lightStart, darkStart)], ['dark', statusTokens(darkStart, darkEnd)]]) {
    for (const state of ['in-progress', 'done', 'blocked', 'pending', 'needs-action', 'paused', 'failed', 'cancelled', 'verifying']) {
      assert.ok(tokens[state]?.foreground && tokens[state]?.background, `${name}/${state} foreground + background token present`);
      const ratio = contrast(tokens[state].foreground, tokens[state].background);
      assert.ok(ratio >= 4.5, `${name}/${state} contrast ${ratio.toFixed(2)} >= 4.5`);
    }
  }
});

test('UX responsive shell: viewport, colour-scheme and RTL/theme shell hooks', () => {
  assert.match(htmlEnLight, /<html lang="en" data-theme="light">/, 'English light shell');
  assert.match(htmlArDark, /<html lang="ar" data-theme="dark" dir="rtl">/, 'Arabic dark shell is RTL');
  assert.ok(!htmlEnLight.includes('dir="rtl"'), 'English shell is not RTL');
  assert.ok(htmlEnLight.includes('<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content" />'), 'viewport keeps user zoom enabled and resizes for the soft keyboard');
  assert.ok(!/user-scalable\s*=\s*no|maximum-scale\s*=/i.test(htmlEnLight), 'zoom is never disabled');
  assert.ok(htmlEnLight.includes('<meta name="color-scheme" content="light dark" />'), 'UA colour-scheme hook precedes the stylesheet');
  assert.ok(htmlEnLight.includes('<meta name="theme-color" media="(prefers-color-scheme: light)" content="#F4F3EF" />'), 'light theme-color meta (Vanthor Warm Ivory)');
  assert.ok(htmlEnLight.includes('<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#141614" />'), 'dark theme-color meta (Vanthor Obsidian)');
  assert.ok(htmlEnLight.includes('meta[name="theme-color"]'), 'theme-color metas stay addressable by the existing selector');
  assert.ok(htmlEnLight.includes('id="v3-menu" aria-label="Open navigation" aria-controls="v3-sidebar" aria-expanded="false"'), 'menu exposes its drawer relationship');
  assert.ok(htmlArDark.includes('id="v3-menu" aria-label="Open navigation" aria-controls="v3-sidebar" aria-expanded="false"'), 'drawer controls exist in Arabic too');
  assert.ok(htmlEnLight.includes('id="v3-view-title">Chat</h1>'), 'title hook preserved for long localized titles');
  assert.ok(SHELL.includes('interactive-widget=resizes-content') && SHELL.includes('name="color-scheme"'), 'shell source carries both hooks');
});

test('UX responsive shell: pre-paint theme bootstrap keeps theme-color in sync for every theme preference', () => {
  const scripts = [...htmlEnLight.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].map((m) => m[2]).filter((s) => s.trim());
  const themeScript = scripts.find((s) => s.includes('shall.v3.theme'));
  assert.ok(themeScript, 'inline theme bootstrap script found');

  const run = ({ saved = null, prefersDark = false, throwStorage = false } = {}) => {
    const dataset = {};
    const meta = {
      content: '#f6f2eb',
      setAttribute(name, value) { if (name === 'content') this.content = value; },
    };
    const context = {
      document: {
        documentElement: { dataset },
        querySelector: (selector) => (selector === 'meta[name="theme-color"]' ? meta : null),
      },
      localStorage: { getItem() { if (throwStorage) throw new Error('storage blocked'); return saved; } },
      matchMedia: (query) => ({ matches: query.includes('prefers-color-scheme: dark') ? prefersDark : false }),
    };
    vm.runInNewContext(themeScript, context);
    return { dataset, meta: meta.content };
  };

  assert.deepEqual(run({ prefersDark: false }), { dataset: { themePreference: 'light', theme: 'light' }, meta: '#F4F3EF' });
  assert.deepEqual(run({ prefersDark: true }), { dataset: { themePreference: 'dark', theme: 'dark' }, meta: '#141614' });
  assert.deepEqual(run({ saved: 'system', prefersDark: true }), { dataset: { themePreference: 'system', theme: 'dark' }, meta: '#141614' });
  assert.deepEqual(run({ saved: 'system', prefersDark: false }), { dataset: { themePreference: 'system', theme: 'light' }, meta: '#F4F3EF' });
  assert.deepEqual(run({ saved: 'midnight' }), { dataset: { themePreference: 'midnight', theme: 'midnight' }, meta: '#0b1020' });
  assert.deepEqual(run({ saved: 'high-contrast' }), { dataset: { themePreference: 'high-contrast', theme: 'high-contrast' }, meta: '#000000' });
  const blocked = run({ throwStorage: true });
  assert.equal(blocked.dataset.theme, 'light', 'storage failure still falls back to light');
  const badSaved = run({ saved: 'neon', prefersDark: true });
  assert.equal(badSaved.dataset.theme, 'dark', 'unknown saved preference falls back to system scheme');
});

// ===========================================================================
// Opt-in static-fixture Chromium pass. No app server, no DB, no Keychain, no
// network: the shell HTML is rendered in-process, its CSS inlined, the client
// module removed and every request aborted. Run:
//   SHALL_V10_UX_RESPONSIVE_BROWSER=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=<playwright-core dir> \
//   SHALL_CHROMIUM_EXECUTABLE_PATH=<cached Chromium binary, optional> \
//   SHALL_V10_UX_RESPONSIVE_EVIDENCE=reports/evidence/...json \
//   SHALL_V10_UX_RESPONSIVE_SCREENSHOTS=reports/evidence/... \
//   node --test test/v10-ux-responsive-shell.test.js
// ===========================================================================
const RUN_LIVE = process.env.SHALL_V10_UX_RESPONSIVE_BROWSER === '1';
const SKIP_LIVE = !RUN_LIVE ? 'opt-in static-fixture browser validation: set SHALL_V10_UX_RESPONSIVE_BROWSER=1' : false;

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const candidates = [process.env.SHALL_PLAYWRIGHT_CORE_PATH, 'playwright-core'].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const mod = req(candidate);
      if (mod && mod.chromium) return mod;
    } catch { /* try the next candidate */ }
  }
  return null;
}

const DEMO_VIEW = [
  '<div class="view-inner">',
  '  <div class="view-title-row"><div><h2>Engineering Reality</h2><p>Synthetic static fixture — capability evidence across requirements, implementation and integration.</p></div></div>',
  '  <div class="card" style="display:grid;gap:10px">',
  '    <div class="row">',
  '      <span class="status st-in_progress"><span class="status-icon" data-icon="progress" aria-hidden="true"></span>In progress</span>',
  '      <span class="status st-done"><span class="status-icon" data-icon="check" aria-hidden="true"></span>Done</span>',
  '      <span class="status st-blocked"><span class="status-icon" data-icon="block" aria-hidden="true"></span>Blocked</span>',
  '      <span class="status st-pending"><span class="status-icon" data-icon="clock" aria-hidden="true"></span>Pending</span>',
  '      <span class="status st-needs_action"><span class="status-icon" data-icon="alert" aria-hidden="true"></span>Needs action</span>',
  '    </div>',
  '    <p class="muted small">Synthetic fixture only. No live data, credentials, devices or network.</p>',
  '  </div>',
  '  <div class="message user"><div class="bubble-user">Check the responsive shell at 360px and 200% zoom.</div></div>',
  '  <div class="message"><div class="message-avatar" aria-hidden="true">S</div><div class="assistant-body"><div class="message-meta"><strong>Shall</strong><span>Static fixture</span></div><div class="rich-response"><p>The composer stays pinned above the mobile navigation while the message area scrolls independently.</p></div></div></div>',
  '</div>',
].join('\n');

function staticFixture(locale, theme) {
  let markup = renderV3Shell({ locale, theme });
  markup = markup.replace('<link rel="stylesheet" href="/v3/style.css" />', `<style>\n${CSS}\n</style>`);
  markup = markup.replace('<script type="module" src="/v3/client.js"></script>', '');
  return markup;
}

test('UX responsive shell: static-fixture Chromium checks (390/360/320, 640x400 zoom, light/dark, ar RTL, reduced motion, focus, touch, statuses)', { skip: SKIP_LIVE, timeout: 240000 }, async () => {
  const playwright = loadPlaywright();
  assert.ok(playwright, 'playwright-core resolvable (set SHALL_PLAYWRIGHT_CORE_PATH); no browser installed automatically');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { dirname, resolve } = await import('node:path');
  const evidencePath = process.env.SHALL_V10_UX_RESPONSIVE_EVIDENCE ? resolve(process.cwd(), process.env.SHALL_V10_UX_RESPONSIVE_EVIDENCE) : null;
  const screenshotDir = process.env.SHALL_V10_UX_RESPONSIVE_SCREENSHOTS ? resolve(process.cwd(), process.env.SHALL_V10_UX_RESPONSIVE_SCREENSHOTS) : null;

  const executablePath = process.env.SHALL_CHROMIUM_EXECUTABLE_PATH || undefined;
  const browser = await playwright.chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const evidence = {
    kind: 'v10-ux-responsive-shell-static-fixture-browser',
    baseCommit: process.env.SHALL_V10_UX_RESPONSIVE_BASE || null,
    fixture: 'renderV3Shell + inlined v3-style.css, client module removed, all network aborted; synthetic demo markup',
    browser: await browser.version(),
    caveats: [
      'Static synthetic fixture only — not the live runtime, no DB/auth/Keychain/device/network.',
      '200% zoom is emulated by a 640×400 CSS viewport (1280×800 at 200%) plus 320px WCAG reflow width.',
      'viewports emulate CSS widths; no physical phone, screen reader, or OS text scaling claim.',
      'Screenshots are viewport captures of the static fixture, not the authenticated app.',
    ],
    results: [],
    screenshots: [],
  };
  const VIEWPORTS = [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'zoom200', width: 640, height: 400 },
    { name: 'mobile390', width: 390, height: 844 },
    { name: 'mobile360', width: 360, height: 800 },
    { name: 'mobile320', width: 320, height: 700 },
  ];
  const SHOTS = [
    ['desktop', 1440, 900, 'en', 'light'],
    ['desktop', 1440, 900, 'en', 'dark'],
    ['mobile390', 390, 844, 'en', 'light'],
    ['mobile390', 390, 844, 'en', 'dark'],
    ['mobile390', 390, 844, 'ar', 'light'],
    ['mobile390', 390, 844, 'ar', 'dark'],
    ['mobile360', 360, 800, 'en', 'light'],
    ['mobile360', 360, 800, 'ar', 'dark'],
  ];
  const shotKeys = new Set(SHOTS.map(([name, , , locale, theme]) => `${name}|${locale}|${theme}`));
  try {
    for (const viewport of VIEWPORTS) {
      for (const theme of ['light', 'dark']) {
        for (const locale of ['en', 'ar']) {
          const context = await browser.newContext({
            viewport: { width: viewport.width, height: viewport.height },
            colorScheme: theme,
            reducedMotion: 'reduce',
          });
          const page = await context.newPage();
          await page.route('**/*', (route) => route.abort());
          await page.route('http://fixture.local/', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: staticFixture(locale, theme) }));
          await page.goto('http://fixture.local/');
          await page.waitForLoadState('domcontentloaded');

          const result = await page.evaluate(({ demo, locale, theme }) => {
            const R = (el) => {
              const r = el.getBoundingClientRect();
              return { left: Math.round(r.left * 100) / 100, top: Math.round(r.top * 100) / 100, right: Math.round(r.right * 100) / 100, bottom: Math.round(r.bottom * 100) / 100, width: Math.round(r.width * 100) / 100, height: Math.round(r.height * 100) / 100 };
            };
            const overlap = (a, b) => !(a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5);
            const view = document.querySelector('#v3-view');
            view.innerHTML = demo;
            document.querySelector('#v3-view-title').textContent = locale === 'ar' ? 'الطيار الآلي للطلبات' : 'Engineering Reality';
            const root = document.documentElement;
            const topbar = R(document.querySelector('.topbar'));
            const title = R(document.querySelector('.topbar-title'));
            const h1el = document.querySelector('.topbar h1');
            const h1 = R(h1el);
            const controls = R(document.querySelector('.topbar-controls'));
            const menu = R(document.querySelector('#v3-menu'));
            const composer = R(document.querySelector('.composer'));
            const composerBar = R(document.querySelector('.composer-bar'));
            const composerLeft = R(document.querySelector('.composer-left'));
            const send = R(document.querySelector('#v3-send'));
            const viewRect = R(view);
            const bottomNav = R(document.querySelector('#v3-bottom'));
            const viewStyle = getComputedStyle(view);
            const titleOverlap = overlap(h1, controls) || overlap(h1, menu);
            const titleInTrack = locale === 'ar' ? h1.left >= controls.right - 0.5 : h1.right <= controls.left + 0.5;

            const statuses = [...view.querySelectorAll('.status')].map((el) => {
              const cs = getComputedStyle(el);
              const rgb = (value) => value.match(/[\d.]+/g).slice(0, 3).map(Number);
              const lum = (value) => { const c = rgb(value).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
              const a = lum(cs.color); const b = lum(cs.backgroundColor);
              const iconContent = getComputedStyle(el.querySelector('.status-icon'), '::before').content;
              const label = el.childNodes[el.childNodes.length - 1].textContent;
              return { label, ratio: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100, glyph: iconContent, whiteSpace: cs.whiteSpace };
            });
            const longStatus = view.querySelector('.st-needs_action');
            const longStatusLabel = longStatus.childNodes[longStatus.childNodes.length - 1];
            const originalLongLabel = longStatusLabel.textContent;
            longStatusLabel.textContent = locale === 'ar' ? 'يتطلب إجراءً من المالك الآن' : 'Needs owner action before continuing this run';
            const card = view.querySelector('.card');
            const statusOverflow = [...view.querySelectorAll('.status')].some((el) => el.getBoundingClientRect().right > card.getBoundingClientRect().right + 0.5 && locale !== 'ar') || [...view.querySelectorAll('.status')].some((el) => el.getBoundingClientRect().left < card.getBoundingClientRect().left - 0.5 && locale === 'ar');
            longStatusLabel.textContent = originalLongLabel;

            const textarea = document.querySelector('#v3-input');
            textarea.focus();
            const focusStyle = getComputedStyle(textarea);
            const focusOutline = { style: focusStyle.outlineStyle, width: focusStyle.outlineWidth, offset: focusStyle.outlineOffset };
            textarea.blur();

            const sidebar = document.querySelector('#v3-sidebar');
            const reduced = { sidebarTransition: getComputedStyle(sidebar).transitionDuration, bottomTransition: getComputedStyle(document.querySelector('#v3-bottom button')).transitionDuration, scrollBehavior: getComputedStyle(view).scrollBehavior };

            const sidebarClosed = R(sidebar);
            const app = document.querySelector('#v3-app');
            app.classList.add('sidebar-open');
            const sidebarOpen = R(sidebar);
            app.classList.remove('sidebar-open');

            const tiny = [...document.querySelectorAll('button, select, label.tool-btn, a.skip-link')]
              .filter((el) => !el.closest('[hidden]') && !el.closest('#v3-sidebar') && el.getBoundingClientRect().width > 0 && !el.classList.contains('skip-link'))
              .map((el) => ({ key: el.id || el.className || el.tagName, ...R(el) }))
              .filter((r) => r.width < 24 || r.height < 24);
            const primaryTouch = ['#v3-menu', '#v3-palette-open', '#v3-send'].map((sel) => ({ sel, ...R(document.querySelector(sel)) }));
            const navTouch = [...document.querySelectorAll('#v3-bottom button')].map((el) => R(el));

            return {
              locale, theme, dataTheme: root.dataset.theme, lang: root.lang, dir: root.dir || 'ltr',
              scrollWidth: root.scrollWidth, innerWidth: window.innerWidth, innerHeight: window.innerHeight,
              topbar, title, h1, controls, menu, composer, composerBar, composerLeft, send, view: viewRect, bottomNav,
              viewPaddingBottom: parseFloat(viewStyle.paddingBottom),
              viewUsable: Math.round((viewRect.height - parseFloat(viewStyle.paddingBottom)) * 100) / 100,
              titleWrap: { h1Height: h1.height, lineHeight: parseFloat(getComputedStyle(h1el).lineHeight), whiteSpace: getComputedStyle(h1el).whiteSpace, overflowWrap: getComputedStyle(h1el).overflowWrap, titleOverlap, titleInTrack },
              composerSingleRow: Math.abs(send.top - composerLeft.top) <= 1,
              composerGapToNav: Math.round((bottomNav.top - composer.bottom) * 100) / 100,
              statuses, statusOverflow, focusOutline,
              reduced, sidebarClosed, sidebarOpen, tiny, primaryTouch, navTouch,
              bodyBackground: getComputedStyle(document.body).backgroundColor,
            };
          }, { demo: DEMO_VIEW, locale, theme });

          const label = `${viewport.name} ${locale} ${theme}`;
          assert.equal(result.dataTheme, theme, `${label}: data-theme resolves`);
          assert.equal(result.lang, locale, `${label}: html lang`);
          assert.equal(result.dir, locale === 'ar' ? 'rtl' : 'ltr', `${label}: html dir`);
          assert.ok(result.scrollWidth <= result.innerWidth + 1, `${label}: no document horizontal overflow (${result.scrollWidth} <= ${result.innerWidth})`);
          assert.ok(result.topbar.left >= -1 && result.topbar.right <= result.innerWidth + 1, `${label}: topbar inside viewport`);
          assert.ok(result.composer.left >= 0 && result.composer.right <= result.innerWidth + 1, `${label}: composer inside viewport`);
          if (viewport.width <= 980) {
            assert.ok(result.composer.bottom <= result.bottomNav.top + 1, `${label}: composer clears bottom-nav (${result.composer.bottom} <= ${result.bottomNav.top})`);
            assert.ok(result.bottomNav.bottom <= result.innerHeight + 1, `${label}: bottom nav inside viewport`);
          }
          assert.ok(result.view.height > 0, `${label}: view keeps usable height`);
          assert.equal(result.tiny.length, 0, `${label}: no visible non-sidebar interactive control below 24px: ${JSON.stringify(result.tiny.slice(0, 4))}`);
          assert.equal(result.titleWrap.titleOverlap, false, `${label}: long title does not overlap topbar controls`);
          assert.equal(result.titleWrap.titleInTrack, true, `${label}: long title stays inside its track`);
          assert.ok(result.titleWrap.h1Height <= 39.5, `${label}: title is clamped to two lines (${result.titleWrap.h1Height}px)`);
          assert.equal(result.statuses.length, 5, `${label}: five semantic statuses present`);
          for (const status of result.statuses) {
            if (!status.label.includes('Needs owner action') && !status.label.includes('يتطلب')) {
              assert.ok(status.ratio >= 4.5, `${label}: status ${status.label} contrast ${status.ratio} >= 4.5`);
              assert.ok(status.glyph && status.glyph !== 'none' && status.glyph !== 'normal', `${label}: status ${status.label} has a non-colour glyph`);
            }
          }
          assert.equal(result.statusOverflow, false, `${label}: long status label wraps inside its card`);
          assert.equal(result.focusOutline.style, 'solid', `${label}: composer textarea keeps a visible focus outline`);
          assert.ok(parseFloat(result.focusOutline.width) >= 2, `${label}: focus ring >= 2px`);
          assert.ok(result.reduced.sidebarTransition.split(',').every((v) => parseFloat(v) === 0), `${label}: reduced motion zeroes sidebar transition (${result.reduced.sidebarTransition})`);
          assert.equal(result.reduced.scrollBehavior, 'auto', `${label}: reduced motion uses auto scroll behaviour`);
          if (viewport.width <= 980) {
            if (locale === 'ar') {
              assert.ok(result.sidebarClosed.left >= result.innerWidth - 1, `${label}: closed RTL drawer is off-canvas on the right`);
              assert.ok(result.sidebarOpen.right <= result.innerWidth + 1 && result.sidebarOpen.left >= 0, `${label}: opened RTL drawer is mirror-positioned inside the viewport`);
            } else {
              assert.ok(result.sidebarClosed.right <= 1, `${label}: closed LTR drawer is off-canvas on the left`);
              assert.ok(result.sidebarOpen.left >= -1 && result.sidebarOpen.right <= result.innerWidth + 1, `${label}: opened LTR drawer is inside the viewport`);
            }
          }
          if (viewport.width <= 980) {
            for (const t of result.primaryTouch) assert.ok(t.width >= 44 && t.height >= 44, `${label}: ${t.sel} is 44px (${t.width}x${t.height})`);
            for (const t of result.navTouch) assert.ok(t.height >= 44, `${label}: bottom-nav target is >=44px high`);
            assert.equal(result.statuses.every((s) => s.whiteSpace === 'normal'), true, `${label}: status labels may wrap on phones`);
            assert.ok(result.composerGapToNav >= -0.5 && result.composerGapToNav <= 8, `${label}: compact composer-to-nav gap (${result.composerGapToNav}px)`);
          }
          if (viewport.name === 'mobile360' || viewport.name === 'mobile390') {
            assert.equal(result.composerSingleRow, true, `${label}: composer controls stay on one row`);
          }
          if (viewport.name === 'zoom200') {
            assert.ok(result.viewUsable >= 130, `${label}: 200% zoom view keeps >=130px usable content (${result.viewUsable}px)`);
            assert.equal(result.viewPaddingBottom, 16, `${label}: zoom view padding is 16px, not 88px`);
          }
          if (viewport.name === 'mobile320') {
            assert.equal(result.viewPaddingBottom, 16, `${label}: view padding stays compact at 320 (16px, was 88px)`);
            assert.ok(result.view.height >= 390, `${label}: 320px view keeps usable height (${result.view.height})`);
          }
          result.pass = true;
          evidence.results.push({ viewport, ...result });

          const key = `${viewport.name}|${locale}|${theme}`;
          if (screenshotDir && shotKeys.has(key)) {
            const file = `${viewport.name}-${locale}-${theme}.png`;
            mkdirSync(screenshotDir, { recursive: true });
            await page.screenshot({ path: `${screenshotDir}/${file}` });
            evidence.screenshots.push({ file, viewport: `${viewport.width}x${viewport.height}`, locale, theme });
          }
          await context.close();
        }
      }
    }
    assert.ok(evidence.results.every((r) => r.pass), 'all static-fixture viewport checks passed');
    assert.ok(evidence.results.length === VIEWPORTS.length * 4, '20 static-fixture combinations executed');
    if (evidencePath) {
      mkdirSync(dirname(evidencePath), { recursive: true });
      writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n');
    }
  } finally {
    await browser.close();
  }
});
