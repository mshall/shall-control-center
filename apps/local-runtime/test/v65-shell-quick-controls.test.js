// V6.5 shell quick controls (w62) — static render and accessibility assertions.
// w61 owns the runtime click handlers; this file proves the shell contract they bind to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderV3Shell } from '../src/v3-shell.js';
import {
  languageQuickControlState, logoMotionClientScript, logoMotionHeadScript, themeQuickControlState,
} from '../src/logoMotion.js';

const html = renderV3Shell();
const arDark = renderV3Shell({ locale: 'ar', theme: 'dark' });
const arLight = renderV3Shell({ locale: 'ar' });
const shellSource = readFileSync(new URL('../src/v3-shell.js', import.meta.url), 'utf8');

function attrsOf(openTag) {
  const body = openTag.replace(/^<[^\s>]+/, '').replace(/\/?>$/, '');
  const attrs = {};
  for (const match of body.matchAll(/([^\s=]+)(?:\s*=\s*"([^"]*)")?/g)) attrs[match[1]] = match[2] ?? '';
  return attrs;
}

function tagsWithAttr(markup, name) {
  const found = [];
  for (const match of markup.matchAll(/<([a-zA-Z][\w:-]*)([^<>]*)>/g)) {
    const attrs = attrsOf(`<${match[1]}${match[2]}>`);
    if (Object.hasOwn(attrs, name)) found.push({ tag: match[1].toLowerCase(), attrs, raw: match[0], index: match.index });
  }
  return found;
}

function byId(markup, id) {
  const match = new RegExp(`<([a-zA-Z][\\w:-]*)\\b[^<>]*\\sid="${id}"[^<>]*>`).exec(markup);
  assert.ok(match, `missing element #${id}`);
  return { tag: match[1].toLowerCase(), attrs: attrsOf(match[0]), raw: match[0], index: match.index };
}

function ruleBody(css, selector) {
  const needle = `${selector} {`;
  const start = css.indexOf(needle);
  assert.ok(start >= 0, `missing CSS rule for ${selector}`);
  const open = start + needle.length;
  const end = css.indexOf('}', open);
  assert.ok(end > open, `unterminated CSS rule for ${selector}`);
  return css.slice(open, end);
}

function sliceBetween(markup, start, end) {
  const a = markup.indexOf(start);
  assert.ok(a >= 0, `missing start marker: ${start}`);
  const b = markup.indexOf(end, a + start.length);
  assert.ok(b > a, `missing end marker after ${start}: ${end}`);
  return markup.slice(a, b);
}

const EXPECTED_IDS = [
  'v3-app', 'v3-sidebar', 'v3-collapse', 'v3-primary-tabs', 'v3-new-chat', 'v3-search-open', 'v3-nav',
  'v3-projects', 'v3-conversations', 'v3-host-state', 'v3-main', 'v3-header', 'v3-menu', 'v3-view-title',
  'v3-view-subtitle', 'v3-mode-select', 'v3-project-select', 'v3-agent-select', 'v3-panel-toggle',
  'v3-palette-open', 'v3-view', 'v3-composer-wrap', 'v3-composer', 'v3-input', 'v3-files', 'v3-mode',
  'v3-model', 'v3-permission', 'v3-send', 'v3-panel', 'v3-panel-close', 'v3-bottom', 'v3-modal',
  'v3-palette', 'v3-toast', 'v3-quick-controls', 'v3-quick-theme', 'v3-quick-locale', 'v3-theme-toggle',
];

test('V6.5 shell quick controls: one region sits immediately beside the brand logo with aria-only compact buttons', () => {
  const sidebar = html.indexOf('<aside id="v3-sidebar"');
  const main = html.indexOf('<main id="v3-main"');
  const sideHead = html.indexOf('<div class="side-head">');
  const brandStart = html.indexOf('<a class="brand" href="/v3">', sideHead);
  const brandEnd = html.indexOf('</a>', brandStart) + 4;
  const region = byId(html, 'v3-quick-controls');
  const collapse = byId(html, 'v3-collapse');
  const nav = html.indexOf('<nav id="v3-primary-tabs"');

  assert.equal(region.tag, 'div');
  assert.equal(region.attrs.class, 'brand-quick-controls');
  assert.equal(region.attrs.role, 'group', '#v3-quick-controls is exposed as a named group region');
  assert.equal(region.attrs['aria-label'], 'Appearance and language');
  assert.ok(sideHead > sidebar && brandStart > sideHead, 'brand anchor is still inside the sidebar side-head');
  assert.ok(brandEnd <= region.index, 'quick controls follow the brand logo anchor directly');
  assert.ok(region.index < collapse.index && collapse.index < nav, 'quick controls sit beside the logo, before collapse and the nav');
  assert.ok(region.index > sidebar && region.index < main, 'quick controls live in the sidebar, never in the main/topbar markup');

  const topbar = sliceBetween(html, '<header id="v3-header"', '</header>');
  assert.ok(!topbar.includes('v3-quick-controls') && !topbar.includes('data-quick-theme') && !topbar.includes('data-quick-locale'), 'topbar/titlebar strip stays untouched');

  const end = html.indexOf('</div>', region.index);
  const regionHtml = html.slice(region.index, end + '</div>'.length);
  assert.equal((regionHtml.match(/<button\b/g) || []).length, 2, 'exactly two quick-control buttons');
  assert.doesNotMatch(regionHtml, /<(?:svg|img|script|foreignObject|iframe|object|embed)\b/i, 'icons use compact characters, not SVG or embedded content');
  assert.doesNotMatch(regionHtml, /\son[a-z]+\s*=/i, 'no inline event handlers are rendered');
  assert.equal((regionHtml.match(/<span class="brand-quick-glyph" aria-hidden="true">/g) || []).length, 2, 'both glyph spans are aria-hidden');

  for (const [marker, id, glyph] of [['data-quick-theme', 'v3-quick-theme', '◐'], ['data-quick-locale', 'v3-quick-locale', 'ع']]) {
    const matches = tagsWithAttr(regionHtml, marker);
    assert.equal(matches.length, 1, `one [${marker}] button`);
    const button = matches[0];
    assert.equal(button.tag, 'button');
    assert.equal(button.attrs.type, 'button');
    assert.equal(button.attrs.id, id);
    assert.ok(button.attrs.class.split(/\s+/).includes('icon-btn') && button.attrs.class.split(/\s+/).includes('brand-quick'));
    assert.ok(button.attrs['aria-label'].length > 0 && button.attrs.title.length > 0, `${id} has accessible label and title`);
    assert.ok(button.attrs['aria-label'] !== button.attrs.title, `${id} announces current state plus the next action`);
    const inner = regionHtml.slice(regionHtml.indexOf('>', button.index) + 1, regionHtml.indexOf('</button>', button.index));
    assert.equal(inner.replace(/<[^>]+>/g, '').trim(), glyph, `${id} displays only its compact glyph`);
    assert.match(inner, /^<span class="brand-quick-glyph" aria-hidden="true">/);
  }
  assert.equal(tagsWithAttr(html, 'data-quick-theme').length, 1, 'there is exactly one theme quick control in the whole shell');
  assert.equal(tagsWithAttr(html, 'data-quick-locale').length, 1, 'there is exactly one locale quick control in the whole shell');
  assert.ok(shellSource.includes('data-quick-theme') && shellSource.includes('data-quick-locale'));
});

test('V6.5 shell quick controls: localized aria-label and title carry the current state and the next action', () => {
  const labels = (markup) => ({
    theme: tagsWithAttr(markup, 'data-quick-theme')[0].attrs,
    locale: tagsWithAttr(markup, 'data-quick-locale')[0].attrs,
    group: byId(markup, 'v3-quick-controls').attrs['aria-label'],
  });

  assert.match(html, /<html lang="en" data-theme="light">/);
  const enLight = labels(html);
  assert.equal(enLight.group, 'Appearance and language');
  assert.equal(enLight.theme['aria-label'], 'Theme: Light. Activate to switch to Dark.');
  assert.equal(enLight.theme.title, 'Theme: Light');
  assert.equal(enLight.locale['aria-label'], 'Language: English. Activate to switch to العربية.');
  assert.equal(enLight.locale.title, 'Language: English');
  assert.equal(enLight.theme['aria-label'], themeQuickControlState({ preference: 'light', locale: 'en' }).ariaLabel);
  assert.equal(enLight.locale['aria-label'], languageQuickControlState({ preference: 'en', locale: 'en' }).ariaLabel);

  assert.match(arDark, /<html lang="ar" data-theme="dark" dir="rtl">/);
  const arabicDark = labels(arDark);
  assert.equal(arabicDark.group, 'المظهر واللغة');
  assert.equal(arabicDark.theme['aria-label'], 'المظهر: داكن. التبديل إلى فاتح.');
  assert.equal(arabicDark.theme.title, 'المظهر: داكن');
  assert.equal(arabicDark.locale['aria-label'], 'اللغة: العربية. التبديل إلى English.');
  assert.equal(arabicDark.locale.title, 'اللغة: العربية');
  assert.match(arabicDark.theme['aria-label'], /داكن/);
  assert.match(arabicDark.theme['aria-label'], /فاتح/);

  const arabicLight = labels(arLight);
  assert.equal(arabicLight.theme['aria-label'], 'المظهر: فاتح. التبديل إلى داكن.');
  assert.equal(arabicLight.theme.title, 'المظهر: فاتح');
  assert.equal(arabicLight.theme['aria-label'], themeQuickControlState({ preference: 'light', locale: 'ar' }).ariaLabel);

  // The helper cycles System -> Light -> Dark -> System; the shell quick control is the
  // requested immediate light/dark toggle, so a dark current state names Light next.
  assert.equal(themeQuickControlState({ preference: 'dark', locale: 'en' }).next, 'system');
  assert.match(labels(renderV3Shell({ theme: 'dark' })).theme['aria-label'], /switch to Light/);
  assert.match(labels(renderV3Shell({ theme: 'dark' })).theme['aria-label'], /Dark/);

  const normalized = labels(renderV3Shell({ locale: 'fr', theme: 'midnight' }));
  assert.match(renderV3Shell({ locale: 'fr', theme: 'midnight' }), /<html lang="en" data-theme="light">/);
  assert.equal(normalized.theme['aria-label'], 'Theme: Light. Activate to switch to Dark.');
});

test('V6.5 shell quick controls: 32px+ targets, wrapping and collapsed/mobile layout are shell-scoped', () => {
  const styleBlocks = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => match[1]);
  const quickCss = styleBlocks.find((block) => block.includes('.brand-quick-controls'));
  assert.ok(quickCss, 'inline shell CSS owns the quick-control rules');
  assert.ok(html.indexOf('<link rel="stylesheet" href="/v3/style.css" />') < html.indexOf(quickCss), 'shell CSS loads after the shared stylesheet without editing v3-style.css');
  assert.ok(!readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8').includes('.brand-quick-controls'), 'v3-style.css was not modified');

  const baseButton = ruleBody(quickCss, '.icon-btn.brand-quick');
  for (const declaration of ['display: inline-grid', 'width: 36px', 'min-width: 36px', 'height: 36px', 'min-height: 36px', 'flex: 0 0 36px']) {
    assert.ok(baseButton.includes(declaration), `expanded target declares ${declaration}`);
  }
  const collapsedButton = ruleBody(quickCss, '.v3-app.collapsed .icon-btn.brand-quick');
  for (const declaration of ['width: 32px', 'min-width: 32px', 'height: 32px', 'min-height: 32px', 'flex: 0 0 32px']) {
    assert.ok(collapsedButton.includes(declaration), `collapsed target declares ${declaration}`);
  }
  const iconRule = ruleBody(quickCss, '.brand-quick-glyph');
  assert.ok(iconRule.includes('font-size: 16px') && iconRule.includes('line-height: 1'));

  const sideHeadRule = ruleBody(quickCss, '.side-head');
  assert.ok(sideHeadRule.includes('flex-wrap: wrap'));
  assert.ok(sideHeadRule.includes('padding-top: 2px'));
  assert.ok(sideHeadRule.includes('padding-top: max(2px, env(safe-area-inset-top, 0px))'), 'safe-area top inset keeps the brand row clear of native chrome');
  const clusterRule = ruleBody(quickCss, '.brand-cluster');
  assert.ok(clusterRule.includes('flex-wrap: wrap') && clusterRule.includes('min-width: 0'));

  assert.ok(quickCss.includes('@media (min-width: 981px)'));
  assert.ok(quickCss.indexOf('.v3-app.collapsed') > quickCss.indexOf('@media (min-width: 981px)'), 'rail overrides are desktop-only; the mobile drawer keeps the base brand-row layout');
  const collapsedSidebar = ruleBody(quickCss, '.v3-app.collapsed .sidebar');
  assert.ok(collapsedSidebar.includes('width: 72px') && collapsedSidebar.includes('flex-basis: 72px') && collapsedSidebar.includes('padding-inline: 2px'));
  const collapsedHead = ruleBody(quickCss, '.v3-app.collapsed .side-head');
  assert.ok(collapsedHead.includes('position: relative') && collapsedHead.includes('display: block'));
  const collapsedCluster = ruleBody(quickCss, '.v3-app.collapsed .brand-cluster');
  assert.ok(collapsedCluster.includes('display: grid'));
  assert.ok(collapsedCluster.includes('grid-template-columns: 32px 32px'));
  assert.ok(collapsedCluster.includes('grid-template-rows: 32px 32px'), 'two fixed 32px rows keep the collapse button clear of the quick controls');
  const collapsedControls = ruleBody(quickCss, '.v3-app.collapsed .brand-quick-controls');
  assert.ok(collapsedControls.includes('grid-column: 1 / -1') && collapsedControls.includes('grid-row: 2'));
  assert.ok(quickCss.includes('.v3-app.collapsed .brand-compact .vanthor-logo { height: 28px; width: 28px; }'));
  assert.ok(quickCss.includes('.v3-app.collapsed #v3-collapse { position: absolute; top: 2px; right: 0; }'));

  assert.ok(!quickCss.includes('.topbar'), 'quick-control CSS never touches the topbar/titlebar strip');
  assert.ok(!/app-region\s*:/.test(quickCss), 'no native drag-region declarations are introduced');
  assert.ok(!/position:\s*(?:fixed|sticky)/.test(quickCss), 'quick controls are not positioned over window chrome');

  const topbar = sliceBetween(html, '<header id="v3-header"', '</header>');
  assert.ok(!topbar.includes('v3-quick-controls'));
  const brandBlock = sliceBetween(html, '<div class="side-head">', '<nav id="v3-primary-tabs"');
  assert.ok(brandBlock.indexOf('<a class="brand"') < brandBlock.indexOf('id="v3-quick-controls"'));
  assert.ok(brandBlock.indexOf('id="v3-quick-controls"') < brandBlock.indexOf('id="v3-collapse"'));
});

test('V6.5 shell quick controls: the old sidebar theme button is gone, leaving only an inert hidden compat anchor', () => {
  const compat = byId(html, 'v3-theme-toggle');
  assert.equal(compat.tag, 'span', 'the old visible theme button is no longer rendered');
  assert.equal(compat.attrs.hidden, '');
  assert.equal(compat.attrs['aria-hidden'], 'true');
  for (const forbidden of ['class', 'type', 'role', 'tabindex', 'onclick']) {
    assert.ok(!Object.hasOwn(compat.attrs, forbidden), `compat anchor must not carry ${forbidden}`);
  }
  assert.ok(sliceBetween(html, '<div class="side-foot">', '</aside>').includes(compat.raw), 'compat anchor stays in the footer for the still-unwired pre-V6.5 client binding');
  assert.doesNotMatch(html, /<button\b[^<>]*\sid="v3-theme-toggle"/, 'no old visible theme button remains in the shell');
  assert.doesNotMatch(html, /aria-label="Toggle theme/, 'no duplicate legacy theme label remains');
  const sidebar = sliceBetween(html, '<aside id="v3-sidebar"', '</aside>');
  assert.doesNotMatch(sidebar, /<button\b[^<>]*\sid="v3-theme-toggle"/);

  const themeButtons = [...html.matchAll(/<button\b[^<>]*>/g)]
    .map((match) => attrsOf(match[0]))
    .filter((attrs) => attrs.id === 'v3-theme-toggle' || Object.hasOwn(attrs, 'data-quick-theme'));
  assert.equal(themeButtons.length, 1, 'the brand-row quick theme control is the only theme button');
  assert.equal(themeButtons[0].id, 'v3-quick-theme');
  assert.equal(tagsWithAttr(sidebar, 'data-theme-set').length, 0, 'no duplicate sidebar theme-set control is left behind');
});

test('V6.5 shell quick controls: the approved Vanthor lockup replaces the 53B mascot; navigation, workspace and footer markup are preserved', () => {
  const logos = [...html.matchAll(/<svg\b[^>]*\bdata-vanthor-logo="(horizontal|symbol)"/g)].map((match) => match[0]);
  assert.equal(logos.length, 3, 'one horizontal lockup + two symbol-only brand slots');
  assert.equal(logos.filter((tag) => tag.includes('data-vanthor-logo="horizontal"')).length, 1);
  assert.equal(logos.filter((tag) => tag.includes('data-vanthor-logo="symbol"')).length, 2);
  assert.match(logos[0], /role="img"[^>]*aria-label="Vanthor"|aria-label="Vanthor"[^>]*role="img"/);
  for (const tag of logos.slice(1)) assert.match(tag, /aria-hidden="true"/);
  assert.equal((html.match(/data-shall-logo-motion=/g) || []).length, 0, 'old mascot markup is no longer rendered');
  assert.equal((html.match(/data-shall-logo-static-fallback/g) || []).length, 0);
  assert.doesNotMatch(html, /Shall Control Center|<title>[^<]*Shall|aria-label="Shall"/);
  assert.match(html, /<title>Vanthor<\/title>/);
  assert.match(html, /<meta name="description" content="Vanthor — The Unified AI Operating Platform" \/>/);
  assert.match(html, /<meta property="og:title" content="Vanthor" \/>/);
  assert.match(html, /<meta property="og:image" content="\/assets\/vanthor\/social\/og-1200x630\.png" \/>/);
  assert.match(html, /<meta name="twitter:card" content="summary_large_image" \/>/);
  assert.match(html, /<link rel="icon" href="\/assets\/vanthor\/favicon\/favicon\.ico" sizes="any" \/>/);
  assert.match(html, /<link rel="icon" type="image\/png" sizes="32x32" href="\/assets\/vanthor\/favicon\/favicon-32\.png" \/>/);
  assert.match(html, /<link rel="apple-touch-icon" sizes="180x180" href="\/assets\/vanthor\/app-icons\/pwa\/apple-touch-icon-180\.png" \/>/);
  assert.match(html, /<meta name="theme-color" media="\(prefers-color-scheme: light\)" content="#F4F3EF" \/>/);
  assert.match(html, /<meta name="theme-color" media="\(prefers-color-scheme: dark\)" content="#141614" \/>/);
  const wordmarkOpen = html.indexOf('<span class="brand-wordmark">');
  const lockupOpen = html.indexOf('data-vanthor-logo="horizontal"');
  assert.ok(wordmarkOpen >= 0 && lockupOpen > wordmarkOpen && lockupOpen < html.indexOf('</a>', wordmarkOpen));
  const brandBlock = sliceBetween(html, '<span class="brand-wordmark">', '</span>');
  assert.ok(brandBlock.includes('viewBox="0 0 320 84"'));
  assert.ok(brandBlock.includes('<g transform="translate(76 -92)" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">'));
  assert.ok(brandBlock.includes('<rect x="2" y="2" width="38" height="38" rx="19"/>'));
  assert.ok(brandBlock.includes('<path d="M44 44 H82 V63 A19 19 0 0 1 44 63 Z"/>'));
  assert.ok(html.includes(logoMotionHeadScript()), 'logo-motion head script is unchanged');
  assert.ok(html.includes(logoMotionClientScript()), 'logo-motion client script is unchanged');
  assert.ok(html.includes('<script type="module" src="/v3/client.js"></script>'));

  for (const id of EXPECTED_IDS) {
    const count = (html.match(new RegExp(`\\sid="${id}"`, 'g')) || []).length;
    assert.equal(count, 1, `#${id} appears exactly once`);
  }
  for (const marker of [
    '<a class="brand" href="/v3">', 'title="Collapse sidebar (⌘B)"',
    'data-i18n="projects"', 'data-i18n="recents"', 'data-i18n="localWorkspace"',
    'data-view="chat"', 'data-view="backlog"', 'data-view="progress"', 'data-view="actions"', 'data-view="more"',
    '<div class="side-foot">', '<div class="avatar" aria-hidden="true">O</div>',
    '<div class="side-user"><strong>Owner</strong><span id="v3-host-state" data-i18n="localWorkspace">Local workspace</span></div>',
    'id="v3-composer"', 'id="v3-panel"', 'id="v3-view"', 'id="v3-primary-tabs"', 'id="v3-nav"',
    'id="v3-projects"', 'id="v3-conversations"', 'id="v3-panel-close"', 'id="v3-menu"',
  ]) assert.ok(html.includes(marker), `preserved shell markup missing: ${marker}`);
  assert.ok(shellSource.includes('renderVanthorLockup(') && shellSource.includes('renderVanthorSymbol('));
  assert.ok(!shellSource.includes('renderShallLogo'));
});

test('V6.5 shell quick controls: every render keeps ids unique, label targets valid and inline scripts parseable', () => {
  for (const [name, markup] of [['default', html], ['ar-dark', arDark], ['ar-light', arLight], ['custom-name', renderV3Shell({ brand: { appName: 'Example' } })]]) {
    const ids = [...markup.matchAll(/\bid="([^"]*)"/g)].map((match) => match[1]);
    const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
    assert.ok(ids.length >= EXPECTED_IDS.length);
    assert.deepEqual([...new Set(duplicates)], [], `${name}: duplicate ids found`);
    assert.equal(new Set(ids).size, ids.length, `${name}: all ids are unique`);
    for (const id of ['v3-quick-controls', 'v3-quick-theme', 'v3-quick-locale', 'v3-theme-toggle']) assert.ok(ids.includes(id), `${name}: #${id}`);
    const labels = [...markup.matchAll(/<label\b[^>]*\bfor="([^"]+)"/g)].map((match) => match[1]);
    for (const target of labels) assert.ok(ids.includes(target), `${name}: label for="${target}" resolves`);
  }
  assert.match(renderV3Shell({ brand: { appName: 'Example' } }), /<title>Example — Workspace<\/title>/);

  const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length >= 3, 'inline theme/logo-motion scripts remain');
  const dir = mkdtempSync(join(tmpdir(), 'shall-w62-scripts-'));
  try {
    let checked = 0;
    scripts.forEach((match, index) => {
      if (/src=/.test(match[1]) || !match[2].trim()) return;
      const file = join(dir, `script-${index}.js`);
      writeFileSync(file, match[2]);
      execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
      checked += 1;
    });
    assert.ok(checked >= 3, 'inline shell scripts were syntax-checked');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
