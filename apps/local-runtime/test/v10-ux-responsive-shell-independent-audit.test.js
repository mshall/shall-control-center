// V10 UX-RESPONSIVE-SHELL — independent post-hoc audit (UX-SHELL-AUDIT, w673).
//
// Audits aade44b256d06970914b594c6c2091434c736cba ("after", w666) against
// 11f90ecbcee6b10e9b398b0608d044b86f965766 ("before").
//
// The default run is static, hermetic and keychain-free: it inspects the
// committed CSS/shell/client sources plus the w666 evidence files. The opt-in
// Chromium section (SHALL_V10_UX_INDEPENDENT_BROWSER=1) re-measures a static
// synthetic fixture only — no app server, DB, auth, Keychain, network or live
// runtime. It records the honest residual that several shell controls are
// still below the advisory 44px target (see the audit document).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { renderV3Shell } from '../src/v3-shell.js';

const BASE = '11f90ecbcee6b10e9b398b0608d044b86f965766';
const AUDITED = 'aade44b256d06970914b594c6c2091434c736cba';
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

const css = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const shellSource = readFileSync(new URL('../src/v3-shell.js', import.meta.url), 'utf8');
const clientSource = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const sidebarModelSource = readFileSync(new URL('../src/sidebarModel.js', import.meta.url), 'utf8');
const docSource = readFileSync(new URL('../../../docs/implementation/workstreams/v10-ux-responsive-shell.md', import.meta.url), 'utf8');

const BEGIN = '/* ===== BEGIN GENERATED design-token bridge (designTokenCss.js from DESIGN_TOKENS; SW-394/SW-406) — DO NOT EDIT BY HAND ===== */';
const END = '/* ===== END GENERATED design-token bridge (regenerate from designTokenCss.js; drift test: v10-p101-token-integration.test.js) ===== */';
const BEFORE_CSS_SHA256 = '4d5da520f5ca8df32b133450a5af72a19a58b4eae53197ea468f9efbd3c3333c';
// Vanthor rebrand baseline (d60fef1e): the approved monochrome palette block is
// inserted after the theme block, so `css` is no longer a literal prefix of the
// historical 11f90 base. This hashes the rebranded prefix that comes before the
// still-exact trailing V10 UX-responsive block.
const VANTHOR_CSS_PREFIX_SHA256 = 'e2d66e2505bf72942eb3d8e7b2764ebb1bd05bae166ab574429c193e1a694109';
const BRIDGE_SHA256 = '09737c8619cad20f4d87e4b3e86bbb8d02a818807d942e7659148504c3a87b19';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const stripComments = (value) => value.replace(/\/\*[\s\S]*?\*\//g, '');
const squash = (value) => value.replace(/\s+/g, ' ').trim();
const liveCss = stripComments(css);

function ruleBody(text, needle) {
  const at = text.indexOf(needle);
  assert.ok(at >= 0, `expected CSS rule present: ${needle}`);
  const open = text.indexOf('{', at);
  assert.ok(open >= 0, `expected CSS block for: ${needle}`);
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  throw new Error(`unbalanced CSS block: ${needle}`);
}

const markerAt = css.indexOf('V10 UX-RESPONSIVE-SHELL — phone reflow');
const uxBlockStart = css.lastIndexOf('/*', markerAt);
const uxBlock = css.slice(uxBlockStart);
const uxLive = stripComments(uxBlock);

let baseCss = null;
try {
  baseCss = execFileSync('git', ['show', `${BASE}:apps/local-runtime/src/v3-style.css`], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
} catch { /* base blob unavailable in this clone: the git comparison test skips */ }

// --- WCAG contrast helpers -------------------------------------------------
function luminance(hex) {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}
function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function statusTokens(block) {
  const tokens = {};
  for (const m of block.matchAll(/--shall-status-([a-z-]+)-(foreground|background|border):\s*(#[0-9a-fA-F]{6});/g)) {
    tokens[m[1]] ??= {};
    tokens[m[1]][m[2]] = m[3];
  }
  return tokens;
}

// ===========================================================================
// 1. Append-only CSS, untouched generated bridge, no new colours/props/motion
// ===========================================================================
test('UX independent audit: generated bridge is byte-identical; Vanthor-rebased CSS prefix + trailing V10 block preserved', (t) => {
  assert.equal(css.split(BEGIN).length - 1, 1, 'one generated bridge BEGIN marker');
  assert.equal(css.split(END).length - 1, 1, 'one generated bridge END marker');
  const bridge = css.slice(css.indexOf(BEGIN), css.indexOf(END) + END.length);
  assert.equal(sha256(bridge), BRIDGE_SHA256, 'generated token bridge is byte-identical to the audited base');
  assert.ok(markerAt > css.indexOf(END), 'V10 block lives after the generated bridge');
  assert.ok(markerAt > css.indexOf('html[dir="rtl"] #v3-sidebar'), 'V10 block is appended after the pre-existing RTL rules');

  if (!baseCss) {
    t.skip('base CSS blob is unavailable in this clone (git show failed); append-only vs base not re-verified');
    return;
  }
  assert.equal(sha256(baseCss), BEFORE_CSS_SHA256, 'historical audited base CSS blob matches the recorded base hash');
  // Vanthor re-based the CSS (header comment + approved monochrome palette block
  // inserted before the base rules); the appended V10 block is still the exact
  // suffix after that rebased prefix, pinned by SHA-256.
  assert.ok(css.trimEnd().endsWith(uxBlock.trim()), 'V10 UX block remains the exact CSS suffix');
  const rebasedPrefix = css.slice(0, css.length - uxBlock.length);
  assert.equal(sha256(rebasedPrefix), VANTHOR_CSS_PREFIX_SHA256, 'rebranded Vanthor CSS prefix matches the current baseline');
  assert.equal(css.slice(rebasedPrefix.length).trim(), uxBlock.trim(), 'the trailing text is still the V10 block');
});

test('UX independent audit: V10 block adds no raw hex, custom-property definitions, physical sides or motion', () => {
  assert.ok(uxBlock.length > 1500, 'V10 block present');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(uxLive), false, 'no raw hex colours in the added block');
  assert.equal(/(?:^|[;{])\s*--[\w-]+\s*:/m.test(uxLive), false, 'no new custom-property definitions in the added block');
  assert.equal(/(?:^|[;{])\s*(?:left|right)\s*:/i.test(uxLive), false, 'no physical left/right declarations');
  assert.equal(/-(?:left|right)\s*:/i.test(uxLive), false, 'no physical margin/padding/border/inset left/right');
  assert.equal(/(?:text-align|float|clear)\s*:\s*(?:left|right)\b/i.test(uxLive), false, 'no physical text-align/float/clear');
  assert.equal(/\b(?:animation|transition)\s*:/i.test(uxLive), false, 'no animation/transition declarations');
  assert.equal(/@keyframes\b/i.test(uxLive), false, 'no keyframes');
  assert.match(uxLive, /padding-inline:/, 'logical inline padding is used');
  assert.match(uxLive, /inset-block-start:/, 'logical block inset is used');
  assert.equal((uxLive.match(/\{/g) || []).length, (uxLive.match(/\}/g) || []).length, 'V10 block braces balance');
  assert.equal((uxLive.match(/@media/g) || []).length, 14, 'documented max-width media queries through round251 rebrand + w891 approvals-center (two phone breakpoints)');
});

test('UX independent audit: raw-hex and custom-property census is unchanged by the slice', (t) => {
  const countHex = (text) => (stripComments(text).match(/#[0-9a-fA-F]{3,8}\b/g) || []).length;
  const countCustomProps = (text) => (stripComments(text).match(/(?:^|[;{])\s*--[\w-]+\s*:/gm) || []).length;
  assert.equal(countHex(css), 143, 'P1-01 raw-hex baseline after w778 single-source token CSS (back to 143)');
  assert.equal(countCustomProps(css), 286, 'custom-property definitions after w778 single-source token CSS (back to 286)');
  if (!baseCss) {
    t.skip('base CSS blob is unavailable in this clone; base/head census comparison not re-verified');
    return;
  }
  // Rebased: the historical 11f90 baseline stays recorded, and the current
  // rebranded baseline is pinned exactly above. The Vanthor palette block adds
  // 38 raw-hex occurrences and 30 custom-property definitions.
  assert.equal(countHex(baseCss), 143, 'historical 11f90 raw-hex baseline preserved');
  assert.equal(countCustomProps(baseCss), 286, 'historical 11f90 custom-property baseline preserved');
  assert.equal(countHex(css) - countHex(baseCss), 0, 'w778 single-source token CSS adds no raw-hex occurrences over the base');
  assert.equal(countCustomProps(css) - countCustomProps(baseCss), 0, 'w778 single-source token CSS adds no custom-property definitions over the base');
});

// ===========================================================================
// 2. Responsive geometry: title clamp, composer compaction, 63px topbar math
// ===========================================================================
test('UX independent audit: title clamp/composer/compact geometry is additive and the 63px context-panel inset is arithmetically consistent', () => {
  const space = {};
  for (const m of liveCss.matchAll(/--shall-space-(\d):\s*(\d+)px;/g)) space[m[1]] = Number(m[2]);
  assert.equal(space[1], 4);
  assert.equal(space[2], 8);
  assert.equal(space[3], 12);
  assert.equal(space[4], 16);

  const topbarTitle = squash(ruleBody(uxLive, '.topbar-title {'));
  assert.equal(topbarTitle, 'min-width: 0;');
  assert.equal(squash(ruleBody(uxLive, '.topbar-title h1 {')), 'min-width: 0; overflow-wrap: anywhere;');

  const h1 = squash(ruleBody(uxLive, '.topbar h1 {'));
  for (const declaration of [
    'display: -webkit-box',
    '-webkit-box-orient: vertical',
    '-webkit-line-clamp: 2',
    'max-height: 2.24em',
    'white-space: normal',
    'overflow: hidden',
    'text-overflow: ellipsis',
    'overflow-wrap: anywhere',
    'line-height: 1.12',
  ]) assert.ok(h1.includes(declaration), `title clamp declares ${declaration}`);

  assert.equal(squash(ruleBody(uxLive, '.view {')), 'padding-bottom: var(--shall-space-4);');
  assert.ok(liveCss.includes('.view { padding: 0 12px 88px; }'), 'base mobile 88px bottom padding still exists earlier in the sheet');
  assert.equal(squash(ruleBody(uxLive, '.composer-wrap {')), 'padding-top: var(--shall-space-1); padding-inline: var(--shall-space-2);');
  assert.equal(squash(ruleBody(uxLive, '.composer {')), 'padding-block: var(--shall-space-2); padding-inline: var(--shall-space-3);');
  assert.equal(squash(ruleBody(uxLive, '.composer-bar {')), 'gap: var(--shall-space-1);');
  assert.equal(squash(ruleBody(uxLive, '.composer-left {')), 'gap: 2px;');
  assert.ok(liveCss.includes('.composer-wrap { padding: 6px 10px calc(68px + env(safe-area-inset-bottom)); }'), 'the tray bottom padding reserved for the fixed nav is untouched');
  assert.equal(squash(ruleBody(uxLive, '.topbar-controls {')), 'gap: 3px;');
  assert.equal(squash(ruleBody(uxLive, '.topbar-controls #v3-project-select {')), 'max-width: 84px;');

  // Topbar height arithmetic: 44px control + 9px*2 block padding + 1px border = 63px.
  assert.ok(liveCss.includes('.topbar { padding: 9px 12px; gap: 7px; min-height: 57px; }'));
  assert.equal(44 + 9 * 2 + 1, 63);
  assert.equal(squash(ruleBody(uxLive, '.context-panel {')), 'inset-block-start: 63px;');
  assert.ok(!uxLive.includes('.topbar {'), 'the topbar itself gains no new fixed height rule');

  // The only standalone height declarations in the block are the four 44px touch fixes.
  const heights = [...uxLive.matchAll(/(?:^|[;{])\s*height\s*:\s*([^;]+);/g)].map((m) => squash(m[1]));
  assert.deepEqual(heights, ['44px', '44px', '44px', '44px', '18px', '20px']);
});

// ===========================================================================
// 3. Touch targets: advisory 44 coverage is explicitly partial (finding F1)
// ===========================================================================
test('UX independent audit: 44px touch rules exist for primary controls, and the below-44 residuals are explicit', () => {
  assert.equal(squash(ruleBody(uxLive, '.icon-btn {')), 'min-width: 44px; min-height: 44px; height: 44px;');
  assert.equal(squash(ruleBody(uxLive, '.send-btn {')), 'width: 44px; height: 44px; min-width: 44px; min-height: 44px;');
  assert.equal(squash(ruleBody(uxLive, '.bottom-nav button {')), 'min-height: 44px;');
  assert.equal(squash(ruleBody(uxLive, '.new-chat,')), 'min-height: 44px;');
  assert.ok(uxLive.includes('.new-chat, .side-search, .side-nav button, .primary-tab, .side-help-open, .side-help-entry, .project-item, .conversation-item { min-height: 44px; }'));
  assert.equal(squash(ruleBody(uxLive, 'button.icon-btn.brand-quick {')), 'flex: 0 0 44px; min-width: 44px; min-height: 44px; width: 44px; height: 44px;');
  assert.equal(squash(ruleBody(uxLive, '.topbar-controls .soft-select, #v3-project-select {')), 'min-height: 44px;');

  // F1 residual: height-only 44px growth leaves these controls under 44 in one dimension.
  const toolBtn = squash(ruleBody(uxLive, '.tool-btn {'));
  assert.equal(toolBtn, 'min-height: 44px; height: 44px;');
  assert.equal(/(?:^|;)\s*(?:width|min-width)\s*:/.test(toolBtn), false, 'tool-btn gets no 44px width');
  assert.ok(liveCss.includes('.tool-btn { width: 30px; height: 30px;'), 'base tool-btn width 30px is unchanged');
  assert.equal(squash(ruleBody(uxLive, '.composer .plain-select {')), 'min-height: 40px;');
  assert.equal(uxLive.includes('.conv-more'), false, 'the 24px conversation overflow button is not touched');
  assert.ok(liveCss.includes('.conv-more { display: inline-grid; place-items: center; min-width: 24px; min-height: 24px;'));
  assert.equal(uxLive.includes('.account-button'), false, 'account button is not grown to 44px by this slice');
  assert.equal(uxLive.includes('.btn.small'), false, 'small buttons are not grown to 44px by this slice');
  assert.equal(uxLive.includes('.tool-btn { width: 44px'), false, 'no claim that tool-btn becomes 44 wide');
});

// ===========================================================================
// 4. Focus-visible rings restored on both outline:0 inputs
// ===========================================================================
test('UX independent audit: focus-visible outline is restored for the composer textarea and palette input', () => {
  assert.ok(liveCss.includes('.composer textarea { width: 100%; border: 0; outline: 0;'), 'base composer textarea still resets outline (specificity trap documented)');
  assert.ok(liveCss.includes('.palette-input-row input { flex: 1; border: 0; outline: 0;'), 'base palette input still resets outline');
  for (const rule of ['.composer textarea:focus-visible {', '.palette-input-row input:focus-visible {']) {
    const body = squash(ruleBody(uxLive, rule));
    assert.equal(body, 'outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--shall-radius-sm);');
  }
  assert.equal(uxLive.includes('outline: 0') || uxLive.includes('outline: none'), false, 'the added block introduces no outline reset');
  assert.ok(liveCss.includes(':focus-visible { outline: var(--shall-focus-ring); outline-offset: var(--shall-focus-ring-offset); }'), 'global token-driven ring remains');
});

// ===========================================================================
// 5. Status contrast in light/dark + non-colour cues
// ===========================================================================
test('UX independent audit: all 9 status token pairs clear 4.5:1 in light and dark; only wrapping changed', () => {
  const states = ['in-progress', 'done', 'blocked', 'pending', 'needs-action', 'paused', 'failed', 'cancelled', 'verifying'];
  const lightBlock = ruleBody(liveCss, ':root {');
  const darkBlock = ruleBody(liveCss, ':root[data-theme="dark"] {');
  const light = statusTokens(lightBlock);
  const dark = statusTokens(darkBlock);
  let lightMin = Infinity;
  let darkMin = Infinity;
  for (const state of states) {
    for (const [name, tokens] of [['light', light], ['dark', dark]]) {
      assert.ok(tokens[state]?.foreground && tokens[state]?.background, `${name}/${state} foreground + background tokens exist`);
      const ratio = contrast(tokens[state].foreground, tokens[state].background);
      if (name === 'light') lightMin = Math.min(lightMin, ratio); else darkMin = Math.min(darkMin, ratio);
      assert.ok(ratio >= 4.5, `${name}/${state} contrast ${ratio.toFixed(2)} >= 4.5`);
    }
  }
  assert.equal(lightMin.toFixed(2), '6.38', 'light minimum matches the recorded 6.38');
  assert.equal(darkMin.toFixed(2), '9.11', 'dark minimum matches the recorded 9.11');
  assert.ok(squash(docSource).includes('lowest 6.38 light / 9.11 dark'), 'workstream doc records the same minimums');

  for (const [cls, slug] of [
    ['st-in_progress', 'in-progress'], ['st-done', 'done'], ['st-blocked', 'blocked'],
    ['st-pending', 'pending'], ['st-needs_action', 'needs-action'], ['st-paused', 'paused'],
    ['st-failed', 'failed'], ['st-cancelled', 'cancelled'], ['st-verifying', 'verifying'],
  ]) {
    const body = squash(ruleBody(liveCss, `.${cls} {`));
    assert.ok(body.includes(`background: var(--shall-status-${slug}-background)`), `${cls} background token`);
    assert.ok(body.includes(`color: var(--shall-status-${slug}-foreground)`), `${cls} foreground token`);
    assert.ok(body.includes(`border-color: var(--shall-status-${slug}-border)`), `${cls} border token`);
  }
  for (const [icon, glyph] of [['progress', '◔'], ['check', '✓'], ['block', '⊘'], ['clock', '◷'], ['alert', '!']]) {
    assert.ok(liveCss.includes(`.status-icon[data-icon="${icon}"]::before { content: "${glyph}"; }`), `non-colour glyph ${icon}`);
  }
  assert.equal(squash(ruleBody(uxLive, '.status, .badge {')), 'max-width: 100%; white-space: normal;');
  assert.equal(squash(ruleBody(uxLive, '.status {')), 'line-height: 1.3;');
  assert.equal(/(?:^|;)\s*(?:color|background|border-color)\s*:/i.test(ruleBody(uxLive, '.status {')), false, 'status colours are not overridden by the slice');
});

// ===========================================================================
// 6. Shell hooks: viewport, color-scheme, theme bootstrap, menu ARIA contract
// ===========================================================================
test('UX independent audit: viewport/color-scheme/theme-color/menu ARIA hooks are present and meaningfully wired', () => {
  const enLight = renderV3Shell({ locale: 'en', theme: 'light' });
  const enDark = renderV3Shell({ locale: 'en', theme: 'dark' });
  const arLight = renderV3Shell({ locale: 'ar', theme: 'light' });
  const arDark = renderV3Shell({ locale: 'ar', theme: 'dark' });

  assert.ok(enLight.includes('<html lang="en" data-theme="light">'));
  assert.ok(enDark.includes('<html lang="en" data-theme="dark">'));
  assert.ok(arLight.includes('<html lang="ar" data-theme="light" dir="rtl">'));
  assert.ok(arDark.includes('<html lang="ar" data-theme="dark" dir="rtl">'));
  assert.equal(enLight.includes('dir="rtl"'), false);
  for (const html of [enLight, enDark, arLight, arDark]) {
    assert.ok(html.includes('<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content" />'));
    assert.equal(/user-scalable\s*=\s*no|maximum-scale\s*=/i.test(html), false, 'zoom is never locked');
    assert.ok(html.includes('<meta name="color-scheme" content="light dark" />'));
    assert.ok(html.includes('<meta name="theme-color" media="(prefers-color-scheme: light)" content="#F4F3EF" />'), 'Vanthor light theme-color meta');
    assert.ok(html.includes('<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#141614" />'), 'Vanthor dark theme-color meta');
    assert.ok(html.indexOf('<meta name="color-scheme"') < html.indexOf('<link rel="stylesheet" href="/v3/style.css" />'), 'color-scheme meta precedes the stylesheet');
    assert.ok(html.indexOf('<meta name="theme-color"') < html.indexOf('shall.v3.theme'), 'theme-color meta precedes the bootstrap script');
    assert.ok(html.includes('id="v3-menu" aria-label="Open navigation" aria-controls="v3-sidebar" aria-expanded="false"'));
    assert.equal((html.match(/id="v3-sidebar"/g) || []).length, 1, 'aria-controls target id is unique');
    assert.ok(html.includes('id="v3-view-title">Chat</h1>'));
  }

  // The client owns runtime ARIA updates: the menu state follows the drawer model.
  assert.ok(shellSource.includes('interactive-widget=resizes-content'));
  assert.ok(shellSource.includes('<meta name="color-scheme" content="light dark" />'));
  assert.ok(clientSource.includes("menu.setAttribute('aria-expanded', model.drawer.trigger.ariaExpanded);"), 'client syncs menu aria-expanded');
  assert.ok(clientSource.includes("menu.setAttribute('aria-controls', model.drawer.trigger.controlsId);"), 'client syncs menu aria-controls');
  assert.ok(sidebarModelSource.includes("ariaExpanded: drawerOpen ? 'true' : 'false'"), 'drawer model flips aria-expanded on open');
  assert.ok(sidebarModelSource.includes("controlsId: 'v3-sidebar'"), 'drawer model controls id matches the shell');
  assert.ok(/html\s*\{[^}]*color-scheme:\s*light\s*;/i.test(liveCss) || /:root\s*\{[^}]*color-scheme:\s*light\s*;/i.test(liveCss), 'light root declares color-scheme: light');
  assert.match(liveCss, /\n\[data-theme="dark"\]\s*\{[^}]*color-scheme:\s*dark/, 'legacy dark alias declares color-scheme: dark');
  assert.match(squash(ruleBody(liveCss, '[data-theme="midnight"] {')), /color-scheme:\s*dark/);
  assert.match(squash(ruleBody(liveCss, '[data-theme="high-contrast"] {')), /color-scheme:\s*dark/);
});

test('UX independent audit: inline theme bootstrap resolves all preferences and keeps theme-color in sync with the client mapping', () => {
  const html = renderV3Shell({ locale: 'en', theme: 'light' });
  const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].map((m) => m[2]).filter((s) => s.trim());
  const themeScript = scripts.find((s) => s.includes('shall.v3.theme'));
  assert.ok(themeScript, 'pre-paint inline theme script exists');

  // The inline mapping and the client applyTheme mapping must stay identical.
  assert.ok(squash(shellSource).includes("resolved === 'midnight' ? '#0b1020' : resolved === 'high-contrast' ? '#000000' : resolved === 'dark' ? '#141614' : '#F4F3EF'"));
  assert.ok(squash(clientSource).includes("value === 'midnight' ? '#0b1020' : value === 'high-contrast' ? '#000000' : value === 'dark' ? '#141614' : '#F4F3EF'"));

  const run = ({ saved = null, prefersDark = false, throwStorage = false } = {}) => {
    const dataset = {};
    const meta = { content: '#f6f2eb', setAttribute(name, value) { if (name === 'content') this.content = value; } };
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

  assert.deepEqual(run({}), { dataset: { themePreference: 'light', theme: 'light' }, meta: '#F4F3EF' });
  assert.deepEqual(run({ prefersDark: true }), { dataset: { themePreference: 'dark', theme: 'dark' }, meta: '#141614' });
  assert.deepEqual(run({ saved: 'light', prefersDark: true }), { dataset: { themePreference: 'light', theme: 'light' }, meta: '#F4F3EF' });
  assert.deepEqual(run({ saved: 'dark', prefersDark: false }), { dataset: { themePreference: 'dark', theme: 'dark' }, meta: '#141614' });
  assert.deepEqual(run({ saved: 'system', prefersDark: true }), { dataset: { themePreference: 'system', theme: 'dark' }, meta: '#141614' });
  assert.deepEqual(run({ saved: 'system', prefersDark: false }), { dataset: { themePreference: 'system', theme: 'light' }, meta: '#F4F3EF' });
  assert.deepEqual(run({ saved: 'midnight' }), { dataset: { themePreference: 'midnight', theme: 'midnight' }, meta: '#0b1020' });
  assert.deepEqual(run({ saved: 'high-contrast' }), { dataset: { themePreference: 'high-contrast', theme: 'high-contrast' }, meta: '#000000' });
  assert.deepEqual(run({ saved: 'neon', prefersDark: true }), { dataset: { themePreference: 'dark', theme: 'dark' }, meta: '#141614' });
  assert.deepEqual(run({ throwStorage: true, prefersDark: true }), { dataset: { theme: 'light' }, meta: '#f6f2eb' });
});

// ===========================================================================
// 7. Evidence honesty: static fixture caveats, before/after consistency, PNGs
// ===========================================================================
test('UX independent audit: w666 evidence is a labelled static fixture, consistent with its metrics, and its screenshots match their claimed viewports', () => {
  const evidence = JSON.parse(readFileSync(new URL('../../../reports/evidence/v10-ux-responsive-shell/after-evidence.json', import.meta.url), 'utf8'));
  const beforeMetrics = JSON.parse(readFileSync(new URL('../../../reports/evidence/v10-ux-responsive-shell/before-metrics.json', import.meta.url), 'utf8'));
  const afterMetrics = JSON.parse(readFileSync(new URL('../../../reports/evidence/v10-ux-responsive-shell/after-metrics.json', import.meta.url), 'utf8'));

  assert.equal(evidence.kind, 'v10-ux-responsive-shell-static-fixture-browser');
  assert.equal(evidence.baseCommit, BASE);
  assert.match(evidence.fixture, /renderV3Shell \+ inlined v3-style\.css, client module removed, all network aborted/);
  assert.match(evidence.fixture, /synthetic demo markup/);
  const caveats = evidence.caveats.join(' ');
  assert.match(caveats, /Static synthetic fixture only — not the live runtime, no DB\/auth\/Keychain\/device\/network/);
  assert.match(caveats, /200% zoom is emulated by a 640×400 CSS viewport/);
  assert.match(caveats, /no physical phone, screen reader, or OS text scaling claim/);
  assert.match(caveats, /Screenshots are viewport captures of the static fixture, not the authenticated app/);

  assert.equal(evidence.results.length, 20, '5 viewports x 2 themes x 2 locales');
  const names = ['desktop', 'zoom200', 'mobile390', 'mobile360', 'mobile320'];
  const widthOf = { desktop: 1440, zoom200: 640, mobile390: 390, mobile360: 360, mobile320: 320 };
  const seen = new Set();
  for (const r of evidence.results) {
    const key = `${r.viewport.name}|${r.locale}|${r.theme}`;
    seen.add(key);
    assert.equal(r.viewport.width, widthOf[r.viewport.name]);
    assert.equal(r.pass, true, `${key} pass flag`);
    assert.equal(r.dataTheme, r.theme);
    assert.equal(r.lang, r.locale);
    assert.equal(r.dir, r.locale === 'ar' ? 'rtl' : 'ltr');
    assert.ok(r.scrollWidth <= r.innerWidth + 1, `${key}: no horizontal document overflow`);
    assert.equal(r.titleWrap.titleOverlap, false, `${key}: long title does not overlap controls`);
    assert.equal(r.titleWrap.titleInTrack, true, `${key}: long title stays inside its track`);
    assert.ok(r.titleWrap.h1Height <= 39.5, `${key}: title clamped to <=2 lines`);
    assert.equal(r.tiny.length, 0, `${key}: no visible non-sidebar control below the 24px WCAG AA floor`);
    assert.equal(r.statusOverflow, false, `${key}: long status label wraps`);
    assert.equal(r.focusOutline.style, 'solid');
    assert.ok(parseFloat(r.focusOutline.width) >= 2);
    assert.equal(r.statuses.length, 5);
    for (const status of r.statuses) {
      assert.ok(status.ratio >= 4.5, `${key}: ${status.label} contrast ${status.ratio}`);
      assert.ok(status.glyph && !['none', 'normal'].includes(status.glyph), `${key}: ${status.label} glyph`);
    }
    assert.equal(r.reduced.scrollBehavior, 'auto');
    assert.ok(r.reduced.sidebarTransition.split(',').every((v) => parseFloat(v) === 0));
    if (r.viewport.width <= 980) {
      assert.equal(r.viewPaddingBottom, 16, `${key}: compact 16px view scroll-end padding`);
      assert.equal(Math.round((r.topbar.bottom - r.topbar.top) * 10) / 10, 63, `${key}: 63px topbar`);
      assert.ok(r.composerGapToNav >= -0.5 && r.composerGapToNav <= 8, `${key}: composer clears bottom nav`);
      for (const t of r.primaryTouch) assert.ok(t.width >= 44 && t.height >= 44, `${key}: ${t.sel} is 44px`);
      for (const t of r.navTouch) assert.ok(t.height >= 44, `${key}: bottom-nav target >=44 high`);
      if (r.locale === 'ar') {
        assert.ok(r.sidebarClosed.left >= r.innerWidth - 1, `${key}: closed RTL drawer off-canvas right`);
        assert.ok(r.sidebarOpen.right <= r.innerWidth + 1 && r.sidebarOpen.left >= 0, `${key}: opened RTL drawer mirrored inside`);
      } else {
        assert.ok(r.sidebarClosed.right <= 1, `${key}: closed LTR drawer off-canvas left`);
        assert.ok(r.sidebarOpen.left >= -1 && r.sidebarOpen.right <= r.innerWidth + 1, `${key}: opened LTR drawer inside`);
      }
    }
    if (['mobile360', 'mobile390', 'zoom200'].includes(r.viewport.name)) {
      assert.equal(r.composerSingleRow, true, `${key}: composer single row`);
    }
    if (r.viewport.name === 'mobile320') {
      assert.equal(r.composerSingleRow, false, `${key}: 320 intentionally uses two compact rows (documented)`);
      assert.ok(r.view.height >= 390);
    }
    if (r.viewport.name === 'zoom200') assert.ok(r.viewUsable >= 130);
  }
  for (const name of names) for (const theme of ['light', 'dark']) for (const locale of ['en', 'ar']) assert.ok(seen.has(`${name}|${locale}|${theme}`), `${name}|${locale}|${theme}`);

  // Before -> after numbers recorded in the workstream doc.
  assert.equal(beforeMetrics.baseCommit, BASE);
  const byName = (metrics, name) => metrics.results.find((r) => r.viewport === name);
  const approx = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 0.05, `${label}: ${actual} ~= ${expected}`);
  approx(byName(beforeMetrics, 'zoom200').viewUsable, 85.5, 'before zoom usable');
  approx(byName(afterMetrics, 'zoom200').viewUsable, 145.5, 'after zoom usable');
  for (const name of ['mobile390', 'mobile360', 'mobile320']) {
    assert.equal(byName(beforeMetrics, name).titleOverlapWithProjectName, true, `${name} before: title overlap`);
    assert.equal(byName(afterMetrics, name).titleOverlapWithProjectName, false, `${name} after: title overlap fixed`);
  }
  assert.equal(byName(beforeMetrics, 'mobile360').composerSingleRow, false);
  assert.equal(byName(afterMetrics, 'mobile360').composerSingleRow, true);
  approx(byName(beforeMetrics, 'mobile360').composer.height, 129.5, 'before 360 composer height');
  approx(byName(afterMetrics, 'mobile360').composer.height, 103.5, 'after 360 composer height');
  assert.equal(byName(afterMetrics, 'mobile320').composerSingleRow, false, '320 stays two-row after (documented)');
  approx(byName(beforeMetrics, 'desktop').viewUsable, 673.5, 'desktop before usable');
  approx(byName(afterMetrics, 'desktop').viewUsable, 673.5, 'desktop unchanged usable');

  // PNG headers: the claimed viewport dimensions are the actual IHDR dims.
  const afterDir = new URL('../../../reports/evidence/v10-ux-responsive-shell/after/', import.meta.url);
  const beforeDir = new URL('../../../reports/evidence/v10-ux-responsive-shell/before/', import.meta.url);
  const png = (url) => {
    const buf = readFileSync(url);
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${url} is a PNG`);
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), hash: sha256(buf) };
  };
  assert.equal(evidence.screenshots.length, 8);
  for (const shot of evidence.screenshots) {
    assert.ok(existsSync(new URL(shot.file, afterDir)), `after/${shot.file} exists`);
    const dims = png(new URL(shot.file, afterDir));
    assert.equal(`${dims.width}x${dims.height}`, shot.viewport, `${shot.file} PNG size matches viewport`);
    assert.ok(existsSync(new URL(shot.file, beforeDir)), `before/${shot.file} exists`);
  }
  const afterFiles = readdirSync(afterDir).filter((f) => f.endsWith('.png')).sort();
  const beforeFiles = readdirSync(beforeDir).filter((f) => f.endsWith('.png')).sort();
  assert.deepEqual(afterFiles, beforeFiles);
  for (const file of afterFiles) {
    const a = png(new URL(file, afterDir)).hash;
    const b = png(new URL(file, beforeDir)).hash;
    if (file.startsWith('desktop-')) assert.equal(a, b, `${file}: desktop bytes are unchanged between base and after`);
    else assert.notEqual(a, b, `${file}: mobile screenshot differs after the fix`);
  }
});

test('UX independent audit: the workstream doc states its static-fixture limits and the recorded numbers', () => {
  const doc = squash(docSource);
  assert.match(doc, /Static synthetic fixture only/);
  assert.match(doc, /200% zoom is emulated\*{0,2} by a 640×400 CSS viewport/);
  assert.match(doc, /No physical phone \/ screen-reader \/ OS text-scaling/);
  assert.match(doc, /Before images were generated from base-commit CSS/);
  assert.match(doc, /not authenticated runtime screenshots/);
  assert.match(doc, /lowest 6\.38 light \/ 9\.11 dark/);
  assert.match(doc, /in-app font-scale setting \(75–150%\) was not separately exercised/);
  assert.match(doc, /The 320px composer intentionally uses two compact rows/);
  // Finding F2: the doc's sentence about Chromium page zoom is technically wrong
  // (CDP offers Emulation.setPageScaleFactor) even though the evidence itself
  // correctly says the 640x400 CSS viewport is only an emulation.
  assert.match(doc, /Chromium offers no page zoom API/);
});

// ===========================================================================
// 8. Opt-in independent static-fixture Chromium probe (not the product runtime)
// ===========================================================================
const RUN_BROWSER = process.env.SHALL_V10_UX_INDEPENDENT_BROWSER === '1';

test('UX independent audit: opt-in Chromium re-measures focus, color-scheme, context panel and the residual under-44 touch targets', { skip: RUN_BROWSER ? false : 'opt-in independent Chromium probe: set SHALL_V10_UX_INDEPENDENT_BROWSER=1', timeout: 120000 }, async () => {
  const req = createRequire(import.meta.url);
  const candidates = [process.env.SHALL_PLAYWRIGHT_CORE_PATH, 'playwright-core'].filter(Boolean);
  let playwright = null;
  for (const candidate of candidates) {
    try {
      const mod = req(candidate);
      if (mod && mod.chromium) { playwright = mod; break; }
    } catch { /* try next */ }
  }
  assert.ok(playwright, 'playwright-core resolvable (set SHALL_PLAYWRIGHT_CORE_PATH)');
  const executablePath = process.env.SHALL_CHROMIUM_EXECUTABLE_PATH || undefined;
  const browser = await playwright.chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const evidencePath = process.env.SHALL_V10_UX_INDEPENDENT_EVIDENCE ? resolve(process.cwd(), process.env.SHALL_V10_UX_INDEPENDENT_EVIDENCE) : null;

  const fixture = (locale, theme) => renderV3Shell({ locale, theme })
    .replace('<link rel="stylesheet" href="/v3/style.css" />', `<style>\n${css}\n</style>`)
    .replace('<script type="module" src="/v3/client.js"></script>', '');
  const evidence = {
    kind: 'v10-ux-responsive-shell-independent-audit-static-fixture-probe',
    auditedCommit: AUDITED,
    baseCommit: BASE,
    fixture: 'renderV3Shell + inlined v3-style.css, client module removed, all network aborted; synthetic static shell only',
    browser: await browser.version(),
    caveats: [
      'Independent static synthetic fixture only — not the live runtime, no DB/auth/Keychain/device/network.',
      'CSS viewport emulation; no real browser page-zoom, OS text scale, screen reader or physical device claim.',
      'Finding F1: several visible shell controls remain below the advisory 44px target; the WCAG 2.2 AA 24px floor holds.',
    ],
    results: [],
  };
  const viewports = [
    { name: 'mobile360', width: 360, height: 800 },
    { name: 'mobile390', width: 390, height: 844 },
    { name: 'mobile320', width: 320, height: 700 },
    { name: 'zoom200', width: 640, height: 400 },
  ];
  try {
    for (const vp of viewports) {
      for (const theme of ['light', 'dark']) {
        const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, colorScheme: theme, reducedMotion: 'reduce' });
        const page = await context.newPage();
        await page.route('**/*', (route) => route.abort());
        await page.route('http://fixture.local/', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: fixture('en', theme) }));
        await page.goto('http://fixture.local/');
        const measured = await page.evaluate(() => {
          const rect = (el) => {
            const r = el.getBoundingClientRect();
            return { width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 };
          };
          const root = document.documentElement;
          const topbar = document.querySelector('.topbar').getBoundingClientRect();

          const textarea = document.querySelector('#v3-input');
          textarea.focus();
          const ta = getComputedStyle(textarea);
          const textareaOutline = { style: ta.outlineStyle, width: ta.outlineWidth, offset: ta.outlineOffset };

          document.querySelector('#v3-palette').hidden = false;
          const paletteInput = document.querySelector('#v3-palette-input');
          paletteInput.focus();
          const pa = getComputedStyle(paletteInput);
          const paletteOutline = { style: pa.outlineStyle, width: pa.outlineWidth, offset: pa.outlineOffset };
          document.querySelector('#v3-palette').hidden = true;

          const panel = document.querySelector('#v3-panel');
          panel.hidden = false;
          const panelTop = panel.getBoundingClientRect().top;

          const controls = [...document.querySelectorAll('button, select, input:not([type=hidden]), textarea, a[href], label.tool-btn, [role=button], summary')]
            .filter((el) => !el.closest('[hidden]') && !el.closest('#v3-sidebar') && !el.classList.contains('skip-link'))
            .filter((el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0);
          const keyOf = (el) => (el.id ? `#${el.id}` : `${el.tagName.toLowerCase()}${el.classList[0] ? `.${el.classList[0]}` : ''}`);
          const under44 = controls.map((el) => ({ key: keyOf(el), ...rect(el) })).filter((r) => r.width < 44 || r.height < 44);
          const below24 = controls.map((el) => ({ key: keyOf(el), ...rect(el) })).filter((r) => r.width < 24 || r.height < 24);
          const primaryTouch = ['#v3-menu', '#v3-palette-open', '#v3-send'].map((sel) => ({ sel, ...rect(document.querySelector(sel)) }));
          return {
            dataTheme: root.dataset.theme,
            colorScheme: getComputedStyle(root).colorScheme,
            scrollWidth: root.scrollWidth,
            innerWidth: window.innerWidth,
            topbarHeight: Math.round(topbar.height * 10) / 10,
            topbarBottom: topbar.bottom,
            panelTop,
            textareaOutline,
            paletteOutline,
            primaryTouch,
            under44,
            below24,
          };
        });
        const label = `${vp.name} ${theme}`;
        assert.equal(measured.dataTheme, theme, `${label}: data-theme`);
        assert.equal(measured.colorScheme, theme, `${label}: computed color-scheme follows the resolved theme`);
        assert.ok(measured.scrollWidth <= measured.innerWidth + 1, `${label}: no horizontal overflow`);
        assert.equal(measured.topbarHeight, 63, `${label}: 63px topbar`);
        assert.equal(measured.panelTop, measured.topbarBottom, `${label}: context panel sits flush under the topbar`);
        assert.deepEqual(measured.textareaOutline, { style: 'solid', width: '2px', offset: '2px' }, `${label}: composer focus-visible ring`);
        assert.deepEqual(measured.paletteOutline, { style: 'solid', width: '2px', offset: '2px' }, `${label}: palette focus-visible ring`);
        for (const t of measured.primaryTouch) assert.ok(t.width >= 44 && t.height >= 44, `${label}: ${t.sel} 44px`);
        assert.equal(measured.below24.length, 0, `${label}: no control below the 24px AA floor`);
        // Finding F1, measured: the 44px advisory is not universal.
        const under44Keys = measured.under44.map((r) => r.key);
        for (const expected of ['#v3-project-select', '#v3-input', '#v3-mode', '#v3-permission', 'label.tool-btn']) {
          assert.ok(under44Keys.includes(expected), `${label}: residual under-44 control recorded: ${expected} (${JSON.stringify(measured.under44.find((r) => r.key === expected))})`);
        }
        if (vp.name === 'zoom200') assert.ok(under44Keys.includes('#v3-model'), `${label}: #v3-model 40px high at 640 (model select only shown above 520px)`);
        evidence.results.push({ viewport: vp, theme, ...measured, pass: true });
        await context.close();
      }
    }
    assert.equal(evidence.results.length, 8);
    if (evidencePath) {
      mkdirSync(dirname(evidencePath), { recursive: true });
      writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
    }
  } finally {
    await browser.close();
  }
});
