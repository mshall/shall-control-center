// V10 H01/H05 — pure deterministic standalone offline help export renderer.
//
// Scope: pure, deterministic, offline. No filesystem, no network, no clock, no
// randomness and no environment reads. The caller supplies the versioned help
// source (docs/help/shall-help.v1.json) or a bundle built by helpBundle.js and
// receives strings plus a name/sha256 manifest. The renderer never writes the
// files itself, never renders product action buttons, and never includes an
// active external reference.
//
// Per locale it emits one self-contained HTML page with:
//   - grouped table of contents, article anchors (`<slug>`) and stable section
//     anchors (`<slug>#<anchor>`, matching helpCenter's locale-independent
//     deep-link format);
//   - an error-code index and a capability/status index;
//   - a read-only "?" contextual-help index when the source is available;
//   - a search box enhanced by one embedded local-only script + JSON index;
//   - a strict Content-Security-Policy meta using SHA-256 hashes for the one
//     inline style block and the one inline script (no 'unsafe-inline');
//   - accessible semantics: h1/h2/h3, nav/main landmarks with labels, a skip
//     link, focus-visible styles, reduced-motion support and light/dark tokens.
//
// Public surface:
//   HELP_STATIC_SCHEMA / HELP_STATIC_PAGE_SCHEMA / HELP_STATIC_VERSION
//   HELP_STATIC_MANIFEST_SCHEMA / HELP_STATIC_VALIDATION_SCHEMA
//   HELP_STATIC_SEARCH_SCHEMA / HELP_STATIC_MANIFEST_FILE
//   HELP_STATIC_CAPABILITIES / HELP_STATIC_UI_TEXT
//   HelpStaticRendererError
//   escapeHtml(value)
//   helpStaticDirection(locale)
//   renderHelpStaticPage(input, locale, options?)
//   renderHelpStaticSite(input, options?)
//   verifyHelpStaticExport(exportResult)
//
// Integrity is not authenticity: the manifest detects accidental or naive
// tampering; an independent signer is still required for adversarial provenance.
// The renderer is not wired into the product UI and does not write files.

import { createHash } from 'node:crypto';
import {
  HELP_BUNDLE_SCHEMA,
  HELP_BUNDLE_SECRET_PATTERNS,
  HELP_BUNDLE_PRIVATE_PATH_PATTERNS,
  buildHelpBundle,
  validateHelpBundle,
  helpSourceHash,
  canonicalJson,
  sha256Hex,
} from './helpBundle.js';
import { helpUiDirection } from './helpUiController.js';

export const HELP_STATIC_SCHEMA = 'shall.help.static.export.v1';
export const HELP_STATIC_PAGE_SCHEMA = 'shall.help.static.page.v1';
export const HELP_STATIC_VERSION = '1.0.0';
export const HELP_STATIC_MANIFEST_SCHEMA = 'shall.help.static.manifest.v1';
export const HELP_STATIC_VALIDATION_SCHEMA = 'shall.help.static.validation.v1';
export const HELP_STATIC_SEARCH_SCHEMA = 'shall.help.static.search.v1';
export const HELP_STATIC_MANIFEST_FILE = 'manifest.json';

export const HELP_STATIC_CAPABILITIES = deepFreeze({
  readOnly: true,
  noAction: true,
  invokesDescribedAction: false,
  submitsPrompts: false,
  writes: false,
  mutates: false,
  network: false,
  dispatches: false,
  changesPermissions: false,
  externalRequests: false,
  externalUrls: false,
  inlineEventHandlers: false,
  actionButtons: false,
  actionTaken: 'none',
  sideEffects: 'none',
});

export const HELP_STATIC_UI_TEXT = deepFreeze({
  en: {
    helpCenter: 'Help Center',
    mainLabel: 'Help topics',
    skipToContent: 'Skip to main content',
    tocTitle: 'Contents',
    tocLabel: 'Table of contents',
    languageLabel: 'Language',
    searchLabel: 'Search help',
    searchPlaceholder: 'Search help',
    searchButton: 'Search',
    clearSearch: 'Clear search',
    searchResultsLabel: 'Search results',
    searchPrompt: 'Search local help. No network request is made.',
    searchNoResults: 'No matching help topics. Try a shorter phrase or browse the contents.',
    searchResultOne: '1 matching topic',
    searchResultMany: '{count} matching topics',
    searchNeedsScript: 'Search needs JavaScript in this offline page. Browse the contents or the error-code index below.',
    semantics: 'Help is read-only. Reading, searching, or following links here never submits a prompt, grants permission, changes settings, or triggers the action it explains.',
    errorIndexTitle: 'Error-code index',
    errorCodeColumn: 'Error code',
    errorMeaningColumn: 'What it means',
    errorTopicColumn: 'Recovery topic',
    noErrorCodes: 'No error codes are listed.',
    flagsTitle: 'Capability and status index',
    flagColumn: 'Capability or flag',
    statusColumn: 'Status',
    topicColumn: 'Help topic',
    flagsNote: 'Capability and environment status comes from the help source. Help never changes these settings.',
    noFlags: 'No capabilities or flags are listed.',
    contextualTitle: 'Contextual help (?) topics',
    contextualNote: 'Each item is a read-only pointer to the help topic for a control. Following it never triggers the action it explains.',
    exampleLabel: 'Synthetic example',
    criticalSafety: 'Critical safety topic',
    permalinkLabel: 'Permalink to this section',
    sectionFallback: 'Section',
    footerNote: 'Offline static help export. No network requests.',
    sourceLabel: 'Help source',
    generatedAtLabel: 'Generated',
    backToTop: 'Back to top',
  },
  ar: {
    helpCenter: 'مركز المساعدة',
    mainLabel: 'مواضيع المساعدة',
    skipToContent: 'تخطَّ إلى المحتوى الرئيسي',
    tocTitle: 'المحتويات',
    tocLabel: 'جدول المحتويات',
    languageLabel: 'اللغة',
    searchLabel: 'ابحث في المساعدة',
    searchPlaceholder: 'ابحث في المساعدة',
    searchButton: 'ابحث',
    clearSearch: 'مسح البحث',
    searchResultsLabel: 'نتائج البحث',
    searchPrompt: 'ابحث في المساعدة المحلية. لا تُرسل أي طلبات عبر الشبكة.',
    searchNoResults: 'لا توجد مواضيع مساعدة مطابقة. جرّب عبارة أقصر أو تصفّح المحتويات.',
    searchResultOne: 'موضوع واحد مطابق',
    searchResultMany: '{count} مواضيع مطابقة',
    searchNeedsScript: 'البحث يحتاج إلى JavaScript في هذه الصفحة المحلية. تصفّح المحتويات أو فهرس رموز الأخطاء أدناه.',
    semantics: 'المساعدة للقراءة فقط. قراءة المساعدة أو البحث فيها أو فتح روابطها لا يرسل طلبًا ولا يمنح إذنًا ولا يغيّر الإعدادات ولا ينفّذ الإجراء الذي تشرحه.',
    errorIndexTitle: 'فهرس رموز الأخطاء',
    errorCodeColumn: 'رمز الخطأ',
    errorMeaningColumn: 'ما يعنيه',
    errorTopicColumn: 'موضوع الاستعادة',
    noErrorCodes: 'لا توجد رموز أخطاء مدرجة.',
    flagsTitle: 'فهرس القدرات والحالات',
    flagColumn: 'القدرة أو الميزة',
    statusColumn: 'الحالة',
    topicColumn: 'موضوع المساعدة',
    flagsNote: 'حالة القدرات والبيئة مأخوذة من مصدر المساعدة. والمساعدة لا تغيّر هذه الإعدادات.',
    noFlags: 'لا توجد قدرات أو ميزات مدرجة.',
    contextualTitle: 'مواضيع المساعدة السياقية (?)',
    contextualNote: 'كل عنصر هنا مجرد إشارة للقراءة فقط إلى موضوع المساعدة الخاص بعنصر تحكم. فتحه لا ينفّذ الإجراء الذي يشرحه.',
    exampleLabel: 'مثال اصطناعي',
    criticalSafety: 'موضوع سلامة حرج',
    permalinkLabel: 'رابط ثابت لهذا القسم',
    sectionFallback: 'قسم',
    footerNote: 'تصدير مساعدة محلية ثابت. لا توجد طلبات عبر الشبكة.',
    sourceLabel: 'مصدر المساعدة',
    generatedAtLabel: 'أُنشئ',
    backToTop: 'العودة إلى الأعلى',
  },
});

export class HelpStaticRendererError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'HelpStaticRendererError';
    this.code = code;
    this.details = details;
  }
}

const TEXT_ENCODER = new TextEncoder();
const LOCALE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const ANCHOR_RE = /^[a-z0-9][a-z0-9-]*$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const HTML_FILE_RE = /^([a-z]{2,3}(?:-[a-z0-9]{1,8})*)\/index\.html$/;
const VALIDATION_GROUPS = Object.freeze([
  'structure', 'manifest', 'hash', 'locale', 'csp', 'external', 'handlers',
  'actions', 'links', 'semantics', 'search', 'script', 'secrets',
]);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asString = (value) => (typeof value === 'string' ? value : value == null ? '' : String(value));

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function uniqueStrings(values) {
  const seen = new Set();
  const result = [];
  for (const value of values) {
    if (typeof value !== 'string' || !value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Escaping, hashing and direction
// ---------------------------------------------------------------------------

const HTML_ESCAPES = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
});

/**
 * Escape text for HTML text. Escapes `& < > " '` and is safe in a quoted
 * attribute too. Internal attributes use `escapeAttribute` (which also escapes
 * `& < > "` and leaves single quotes readable inside a double-quoted value).
 * Use this export whenever an attribute value may carry arbitrary model text.
 */
export function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);
}

function escapeAttribute(value) {
  return String(value == null ? '' : value).replace(/[&<>"]/g, (character) => HTML_ESCAPES[character]);
}

function hashBase64(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('base64');
}

/** Direction for a locale tag (`ar` and other RTL bases are `rtl`). */
export function helpStaticDirection(locale) {
  return helpUiDirection(locale);
}

function escapeJsonForScript(value) {
  // `<` neutralises `</script` and `<!--`; the other characters are legal
  // JSON escapes and keep the payload a pure data block.
  return String(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

// ---------------------------------------------------------------------------
// Input resolution
// ---------------------------------------------------------------------------

function normalizeOptions(options) {
  if (options === undefined || options === null) return {};
  if (!isRecord(options)) {
    throw new HelpStaticRendererError('help-static/invalid-options', 'options must be an object');
  }
  return options;
}

function resolveInput(input, options) {
  if (!isRecord(input)) {
    throw new HelpStaticRendererError(
      'help-static/invalid-input',
      'renderHelpStaticSite/renderHelpStaticPage require a help source or help bundle object',
    );
  }

  const isBundle = input.schema === HELP_BUNDLE_SCHEMA
    || (isRecord(input.articles) && isRecord(input.articles.byLocale));

  let bundle;
  let source = null;
  let bundleValidation;

  if (isBundle) {
    bundle = input;
    bundleValidation = validateHelpBundle(bundle);
    if (!bundleValidation.ok) {
      throw new HelpStaticRendererError('help-static/invalid-bundle', 'help bundle failed validation', {
        failures: bundleValidation.failures,
        warnings: bundleValidation.warnings,
      });
    }
    if (options.source !== undefined && options.source !== null) {
      if (!isRecord(options.source) || !Array.isArray(options.source.articles)) {
        throw new HelpStaticRendererError('help-static/invalid-source', 'options.source must be a help source object');
      }
      const sourceHash = helpSourceHash(options.source);
      if (bundle.generatedFrom?.sourceHash !== sourceHash) {
        throw new HelpStaticRendererError(
          'help-static/source-mismatch',
          'options.source does not match the bundle source hash',
          { expected: bundle.generatedFrom?.sourceHash ?? null, actual: sourceHash },
        );
      }
      source = options.source;
    }
  } else if (Array.isArray(input.articles)) {
    source = input;
    const buildOptions = {};
    if (typeof options.generatedAt === 'string') buildOptions.generatedAt = options.generatedAt;
    bundle = buildHelpBundle(source, buildOptions);
    bundleValidation = validateHelpBundle(bundle);
    if (!bundleValidation.ok) {
      throw new HelpStaticRendererError('help-static/invalid-bundle', 'help source produced an invalid bundle', {
        failures: bundleValidation.failures,
        warnings: bundleValidation.warnings,
      });
    }
  } else {
    throw new HelpStaticRendererError(
      'help-static/invalid-input',
      'input must be a shall.help.source.v1 source (articles array) or a shall.help.bundle.v1 bundle',
    );
  }

  return { bundle, source, bundleValidation };
}

function resolveLocales(bundle, requested) {
  const declared = uniqueStrings(Array.isArray(bundle.locale?.locales) ? bundle.locale.locales : []);
  if (declared.length === 0) {
    throw new HelpStaticRendererError('help-static/no-locales', 'help bundle declares no locales');
  }
  for (const locale of declared) {
    if (!LOCALE_RE.test(locale)) {
      throw new HelpStaticRendererError('help-static/unsafe-locale', 'help locale must be a safe BCP-47 tag', { locale });
    }
  }
  if (requested === undefined || requested === null) return declared;
  if (!Array.isArray(requested)) {
    throw new HelpStaticRendererError('help-static/invalid-options', 'options.locales must be an array of locale tags');
  }
  const locales = uniqueStrings(requested);
  if (locales.length === 0) {
    throw new HelpStaticRendererError('help-static/invalid-options', 'options.locales must not be empty');
  }
  for (const locale of locales) {
    if (!declared.includes(locale)) {
      throw new HelpStaticRendererError('help-static/unknown-locale', 'options.locales contains an undeclared locale', { locale });
    }
  }
  return locales;
}

function assertSafeAnchors(bundle, locales) {
  for (const locale of locales) {
    const articles = Array.isArray(bundle.articles.byLocale[locale]) ? bundle.articles.byLocale[locale] : [];
    const slugs = new Set();
    for (const article of articles) {
      if (!isRecord(article) || typeof article.slug !== 'string' || !SLUG_RE.test(article.slug)) {
        throw new HelpStaticRendererError(
          'help-static/unsafe-identifier',
          'article slug must match ^[a-z0-9][a-z0-9-]*$',
          { locale, articleId: article?.id ?? null },
        );
      }
      if (slugs.has(article.slug)) {
        throw new HelpStaticRendererError('help-static/unsafe-identifier', 'duplicate article slug', {
          locale,
          slug: article.slug,
        });
      }
      slugs.add(article.slug);
      const seenAnchors = new Set();
      const sections = Array.isArray(article.sections) ? article.sections : [];
      for (const section of sections) {
        if (!isRecord(section) || typeof section.id !== 'string' || !ANCHOR_RE.test(section.id)) {
          throw new HelpStaticRendererError(
            'help-static/unsafe-identifier',
            'section anchor must match ^[a-z0-9][a-z0-9-]*$',
            { locale, articleId: article.id, anchor: section?.id ?? null },
          );
        }
        if (seenAnchors.has(section.id)) {
          throw new HelpStaticRendererError('help-static/unsafe-identifier', 'duplicate section anchor', {
            locale,
            articleId: article.id,
            anchor: section.id,
          });
        }
        seenAnchors.add(section.id);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Localized helpers
// ---------------------------------------------------------------------------

function localizeLabel(entry, locale, fallbackLocale = 'en') {
  if (typeof entry === 'string') return entry;
  if (!isRecord(entry)) return '';
  const base = String(locale).split('-')[0];
  for (const key of [locale, base, fallbackLocale, 'en']) {
    if (typeof entry[key] === 'string' && entry[key]) return entry[key];
  }
  return '';
}

function buildUi(locale, localeMeta) {
  const base = String(locale).split('-')[0];
  const selected = HELP_STATIC_UI_TEXT[base] ?? HELP_STATIC_UI_TEXT.en;
  const ui = { ...HELP_STATIC_UI_TEXT.en, ...selected };
  const localizedTitle = localizeLabel(localeMeta?.uiText?.helpCenter, locale);
  if (localizedTitle) ui.helpCenter = localizedTitle;
  return ui;
}

function localeDisplayName(localeMeta, locale) {
  const names = localeMeta?.localeNames;
  if (isRecord(names) && typeof names[locale] === 'string' && names[locale]) return names[locale];
  return locale;
}

// ---------------------------------------------------------------------------
// Source-only extras: synthetic examples and contextual (?) help entries
// ---------------------------------------------------------------------------

function collectSourceExtras(source, locale, articles) {
  const examplesByArticle = new Map();
  const contextualEntries = [];
  if (!source) return { examplesByArticle, contextualEntries };

  const sourceArticles = new Map();
  for (const article of Array.isArray(source.articles) ? source.articles : []) {
    if (isRecord(article) && typeof article.id === 'string') sourceArticles.set(article.id, article);
  }

  for (const article of articles) {
    const src = sourceArticles.get(article.id);
    if (!src || !Array.isArray(src.examples)) continue;
    const examples = [];
    for (const example of src.examples) {
      if (!isRecord(example) || example.synthetic !== true) continue;
      if (example.locale !== locale) continue;
      if (typeof example.text !== 'string' || !example.text.trim()) continue;
      examples.push({ id: asString(example.id), text: example.text });
    }
    examples.sort((a, b) => compareStrings(a.id, b.id) || compareStrings(a.text, b.text));
    if (examples.length > 0) examplesByArticle.set(article.id, examples);
  }

  const articleById = new Map(articles.map((article) => [article.id, article]));
  for (const entry of Array.isArray(source.interactiveEntries) ? source.interactiveEntries : []) {
    if (!isRecord(entry)) continue;
    const article = articleById.get(entry.articleId);
    if (!article) continue;
    const anchor = typeof entry.anchor === 'string' && entry.anchor ? entry.anchor : null;
    if (anchor !== null && !article.sections.some((section) => section.id === anchor)) continue;
    const helpId = asString(entry.helpId ?? entry.id);
    if (!helpId) continue;
    const accessibleName = localizeLabel(entry.accessibleName, locale);
    contextualEntries.push({
      helpId,
      kind: asString(entry.kind),
      name: accessibleName || helpId,
      deepLink: anchor ? `${article.slug}#${anchor}` : article.slug,
    });
  }
  contextualEntries.sort((a, b) => compareStrings(a.helpId, b.helpId) || compareStrings(a.deepLink, b.deepLink));
  return { examplesByArticle, contextualEntries };
}

// ---------------------------------------------------------------------------
// Search data (embedded as application/json; never executed)
// ---------------------------------------------------------------------------

function buildSearchData(locale, articles, extras, ui) {
  return {
    schema: HELP_STATIC_SEARCH_SCHEMA,
    locale,
    documents: articles.map((article) => ({
      id: article.id,
      slug: article.slug,
      title: article.title,
      category: article.category,
      categoryLabel: article.categoryLabel || '',
      criticalSafety: article.criticalSafety === true,
      labels: Array.isArray(article.labels) ? [...article.labels] : [],
      aliases: Array.isArray(article.aliases) ? [...article.aliases] : [],
      errorCodes: Array.isArray(article.errorCodes) ? [...article.errorCodes] : [],
      headings: Array.isArray(article.headings) ? [...article.headings] : [],
      sections: (Array.isArray(article.sections) ? article.sections : []).map((section) => ({
        id: section.id,
        heading: section.heading,
        text: section.text,
      })),
      examples: (extras.examplesByArticle.get(article.id) ?? []).map((example) => example.text),
    })),
    ui: {
      prompt: ui.searchPrompt,
      noResults: ui.searchNoResults,
      resultOne: ui.searchResultOne,
      resultMany: ui.searchResultMany,
      needsScript: ui.searchNeedsScript,
    },
    capabilities: {
      readOnly: true,
      noAction: true,
      network: false,
      localOnly: true,
    },
  };
}

// ---------------------------------------------------------------------------
// Static CSS and client script (both fixed; hashed in the CSP meta)
// ---------------------------------------------------------------------------

const HELP_STATIC_STYLE = String.raw`
:root {
  color-scheme: light dark;
  --bg: #ffffff;
  --fg: #17202a;
  --muted: #55606d;
  --border: #cfd6df;
  --surface: #f3f6fa;
  --accent: #0b57d0;
  --accent-contrast: #ffffff;
  --focus: #b23c0a;
  --target: #fff3bf;
  --radius: 10px;
  --measure: 76rem;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #10141a;
    --fg: #e7edf4;
    --muted: #a8b4c2;
    --border: #3a4656;
    --surface: #18202a;
    --accent: #8ab4ff;
    --accent-contrast: #0b1f3a;
    --focus: #ffb86b;
    --target: #3a2f12;
  }
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
[hidden] { display: none !important; }
body {
  margin: 0;
  color: var(--fg);
  background: var(--bg);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Tahoma, "Noto Sans Arabic", sans-serif;
  line-height: 1.65;
}
:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
a { color: var(--accent); text-underline-offset: 0.18em; }
a:hover { text-decoration-thickness: 2px; }
.identifier, code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  direction: ltr;
  unicode-bidi: isolate;
  overflow-wrap: anywhere;
}
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
.skip-link {
  position: absolute;
  inset-block-start: -10rem;
  inset-inline-start: 1rem;
  z-index: 100;
  padding: 0.6rem 0.9rem;
  border-radius: var(--radius);
  background: var(--accent);
  color: var(--accent-contrast);
}
.skip-link:focus { inset-block-start: 1rem; }
.page-header, .toc, main, .page-footer {
  width: 100%;
  max-width: var(--measure);
  margin-inline: auto;
  padding-inline: clamp(1rem, 4vw, 2.5rem);
}
.page-header { padding-block: 1.5rem 0.75rem; }
h1 { margin: 0 0 0.35rem; font-size: clamp(1.6rem, 4vw, 2.4rem); line-height: 1.2; }
h2 { line-height: 1.25; }
.locale-nav { display: flex; flex-wrap: wrap; gap: 0.4rem 0.8rem; align-items: center; margin-block: 0.35rem 0.8rem; }
.locale-nav ul { display: flex; flex-wrap: wrap; gap: 0.4rem 0.8rem; margin: 0; padding: 0; list-style: none; }
.locale-nav .locale-label { color: var(--muted); }
.locale-nav [aria-current="page"] { color: inherit; font-weight: 700; text-decoration: none; }
.search-panel {
  margin-block: 0.75rem 0.25rem;
  padding: 0.85rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
}
.search-form { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: end; }
.search-form label { flex: 0 0 100%; font-weight: 700; }
.search-form input[type="search"] {
  flex: 1 1 16rem;
  min-width: 0;
  padding: 0.55rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
  color: var(--fg);
  font: inherit;
}
.search-form button {
  padding: 0.55rem 0.9rem;
  border: 1px solid var(--accent);
  border-radius: var(--radius);
  background: var(--accent);
  color: var(--accent-contrast);
  font: inherit;
  cursor: pointer;
}
.search-form button[type="button"] { background: transparent; color: var(--accent); }
.search-status { margin: 0.55rem 0 0; color: var(--muted); }
.search-results { margin: 0.5rem 0 0; padding-inline-start: 1.25rem; }
.search-results li { margin-block: 0.7rem; }
.search-results .result-title { font-weight: 700; }
.search-results .snippet { margin: 0.15rem 0 0; color: var(--muted); overflow-wrap: anywhere; }
.search-results .result-meta { margin: 0.1rem 0 0; color: var(--muted); font-size: 0.88rem; }
.noscript { margin: 0.55rem 0 0; }
.toc { margin-block: 1rem; padding-block: 1rem; border-block: 1px solid var(--border); }
.toc h2 { margin: 0 0 0.5rem; font-size: 1.35rem; }
.toc-group { margin-block: 0.8rem; }
.toc-group h3 { margin: 0 0 0.25rem; font-size: 1.02rem; }
.toc-group ul { margin: 0; padding-inline-start: 1.25rem; }
main { padding-block: 1rem 2rem; }
.semantics {
  margin-block: 0.5rem 1.5rem;
  padding: 0.75rem 1rem;
  border-inline-start: 4px solid var(--accent);
  border-radius: var(--radius);
  background: var(--surface);
}
.help-article { margin-block: 2.5rem; scroll-margin-block-start: 1rem; }
.article-header h2 { margin-block: 0 0.35rem; font-size: clamp(1.35rem, 3vw, 1.8rem); }
.article-meta { margin-block: 0.25rem; color: var(--muted); }
.badge {
  display: inline-block;
  padding: 0.05rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 0.82rem;
}
.badge-critical { border-color: var(--focus); color: var(--focus); font-weight: 700; }
.help-section { margin-block: 1.35rem; scroll-margin-block-start: 1rem; }
.help-article:target, .help-section:target { background: var(--target); }
.section-heading-row { display: flex; align-items: baseline; gap: 0.5rem; }
.section-heading-row h3 { flex: 1 1 auto; margin: 0; font-size: 1.1rem; }
.anchor-link { margin-inline-start: auto; padding: 0.05rem 0.35rem; border-radius: 4px; text-decoration: none; font-weight: 700; }
.section-text { margin: 0.35rem 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.examples { margin-block: 1rem; padding: 0.6rem 0.9rem; border: 1px dashed var(--border); border-radius: var(--radius); }
.examples-title { margin: 0 0 0.25rem; }
.examples ul { margin: 0; padding-inline-start: 1.25rem; }
.examples li { margin-block: 0.4rem; overflow-wrap: anywhere; }
.index { margin-block: 2.5rem; }
.index h2 { margin-block: 0 0.5rem; }
.index-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
.index-table th, .index-table td {
  padding: 0.45rem 0.55rem;
  border: 1px solid var(--border);
  text-align: start;
  vertical-align: top;
  overflow-wrap: anywhere;
}
.index-table thead th { background: var(--surface); }
.index-table th[scope="row"] { font-weight: 600; }
.contextual-list { padding-inline-start: 1.25rem; }
.contextual-list li { margin-block: 0.4rem; overflow-wrap: anywhere; }
.question-mark { font-weight: 700; }
.page-footer { padding-block: 1rem 2rem; border-block-start: 1px solid var(--border); color: var(--muted); font-size: 0.9rem; }
.page-footer p { margin-block: 0.35rem; }
.page-footer a[href="#top"] { font-weight: 600; }
@media (max-width: 42rem) {
  .index-table, .index-table thead, .index-table tbody, .index-table tr, .index-table th, .index-table td {
    display: block;
    width: 100%;
  }
  .index-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .index-table tr {
    margin-block: 0.75rem;
    padding: 0.5rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .index-table th, .index-table td { padding: 0.25rem 0; border: 0; }
  .index-table td::before {
    content: attr(data-label) ": ";
    font-weight: 700;
    color: var(--muted);
  }
}
@media print {
  .skip-link, .locale-nav, .search-panel { display: none !important; }
  body { background: #ffffff; color: #000000; }
  a { color: inherit; }
}
`;

const HELP_STATIC_CLIENT_SCRIPT = String.raw`(function () {
  'use strict';
  var indexEl = document.getElementById('help-search-index');
  var form = document.getElementById('help-search-form');
  var input = document.getElementById('help-search');
  var statusEl = document.getElementById('help-search-status');
  var resultsEl = document.getElementById('help-search-results');
  var clearEl = document.getElementById('help-search-clear');
  if (!indexEl || !form || !input || !statusEl || !resultsEl) return;
  var data;
  try { data = JSON.parse(indexEl.textContent || '{}'); } catch (error) { return; }
  var docs = Array.isArray(data.documents) ? data.documents : [];
  var ui = data.ui && typeof data.ui === 'object' ? data.ui : {};
  if (!docs.length) return;

  function text(value) { return String(value == null ? '' : value); }
  function fold(value) {
    return text(value).toLowerCase()
      .replace(/[\u064B-\u0652\u0640]/g, '')
      .replace(/[\u0623\u0625\u0622]/g, '\u0627')
      .replace(/\u0649/g, '\u064A')
      .replace(/\u0629/g, '\u0647')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .replace(/^\s+|\s+$/g, '');
  }

  docs.forEach(function (doc) {
    doc._title = fold(doc.title);
    doc._headings = fold((doc.headings || []).join(' '));
    doc._aliases = fold((doc.aliases || []).join(' '));
    doc._codes = fold((doc.errorCodes || []).join(' '));
    doc._category = fold(doc.categoryLabel);
    doc._labels = fold((doc.labels || []).join(' '));
    doc._examples = fold((doc.examples || []).join(' '));
    doc._body = fold((doc.sections || []).map(function (section) {
      return text(section.heading) + ' ' + text(section.text);
    }).join(' '));
  });

  function queryTerms(query) {
    var folded = fold(query);
    if (!folded) return [];
    var parts = folded.split(' ');
    var terms = [];
    for (var i = 0; i < parts.length; i += 1) {
      if (parts[i] && terms.indexOf(parts[i]) === -1) terms.push(parts[i]);
    }
    return terms;
  }

  function scoreDocument(doc, terms) {
    var score = 0;
    for (var i = 0; i < terms.length; i += 1) {
      var term = terms[i];
      var any = false;
      if (doc._title.indexOf(term) !== -1) { score += 10; any = true; }
      if (doc._headings.indexOf(term) !== -1) { score += 5; any = true; }
      if (doc._aliases.indexOf(term) !== -1) { score += 4; any = true; }
      if (doc._codes.indexOf(term) !== -1) { score += 6; any = true; }
      if (doc._category.indexOf(term) !== -1) { score += 2; any = true; }
      if (doc._labels.indexOf(term) !== -1) { score += 1; any = true; }
      if (doc._examples.indexOf(term) !== -1) { score += 1; any = true; }
      if (doc._body.indexOf(term) !== -1) { score += 1; any = true; }
      if (!any) return 0;
    }
    return score;
  }

  function findMatches(terms) {
    var hits = [];
    for (var i = 0; i < docs.length; i += 1) {
      var score = scoreDocument(docs[i], terms);
      if (score > 0) hits.push({ doc: docs[i], score: score });
    }
    hits.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if (a.doc.slug < b.doc.slug) return -1;
      if (a.doc.slug > b.doc.slug) return 1;
      return 0;
    });
    return hits;
  }

  function matchedSection(doc, terms) {
    var sections = Array.isArray(doc.sections) ? doc.sections : [];
    for (var i = 0; i < sections.length; i += 1) {
      var hay = fold(text(sections[i].heading) + ' ' + text(sections[i].text));
      for (var j = 0; j < terms.length; j += 1) {
        if (hay.indexOf(terms[j]) !== -1) return sections[i];
      }
    }
    return sections.length ? sections[0] : null;
  }

  function excerpt(value) {
    var raw = text(value).replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    return raw.length > 220 ? raw.slice(0, 219) + '\u2026' : raw;
  }

  function clear(element) {
    while (element.firstChild) element.removeChild(element.firstChild);
  }

  function renderResults(query) {
    var terms = queryTerms(query);
    clear(resultsEl);
    if (clearEl) clearEl.hidden = !input.value;
    if (!terms.length) {
      statusEl.textContent = text(ui.prompt);
      return;
    }
    var hits = findMatches(terms);
    if (!hits.length) {
      statusEl.textContent = text(ui.noResults);
      return;
    }
    statusEl.textContent = hits.length === 1
      ? text(ui.resultOne)
      : text(ui.resultMany).replace('{count}', String(hits.length));
    for (var i = 0; i < hits.length; i += 1) {
      var doc = hits[i].doc;
      var section = matchedSection(doc, terms);
      var item = document.createElement('li');
      var link = document.createElement('a');
      link.className = 'result-title';
      link.setAttribute('href', '#' + doc.slug + (section ? '#' + section.id : ''));
      link.textContent = text(doc.title);
      item.appendChild(link);
      if (section) {
        var snippet = document.createElement('p');
        snippet.className = 'snippet';
        snippet.textContent = excerpt(text(section.heading) + ': ' + text(section.text));
        item.appendChild(snippet);
      }
      var meta = document.createElement('p');
      meta.className = 'result-meta';
      meta.textContent = (doc.categoryLabel ? text(doc.categoryLabel) + ' \u00b7 ' : '') + text(doc.slug);
      item.appendChild(meta);
      resultsEl.appendChild(item);
    }
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    renderResults(input.value);
  });
  input.addEventListener('input', function () { renderResults(input.value); });
  input.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && input.value) {
      input.value = '';
      renderResults('');
    }
  });
  if (clearEl) {
    clearEl.addEventListener('click', function () {
      input.value = '';
      renderResults('');
      input.focus();
    });
  }
})();`;

// ---------------------------------------------------------------------------
// HTML fragment renderers
// ---------------------------------------------------------------------------

function renderLocaleNav(locales, locale, localeMeta, ui) {
  if (locales.length <= 1) return '';
  const items = locales.map((code) => {
    const name = localeDisplayName(localeMeta, code);
    const isCurrent = code === locale;
    return `        <li><a href="../${escapeAttribute(code)}/index.html" hreflang="${escapeAttribute(code)}" lang="${escapeAttribute(code)}" dir="${helpStaticDirection(code)}"${isCurrent ? ' aria-current="page"' : ''}>${escapeHtml(name)}</a></li>`;
  }).join('\n');
  return `<nav class="locale-nav" aria-label="${escapeAttribute(ui.languageLabel)}">
      <span class="locale-label">${escapeHtml(ui.languageLabel)}</span>
      <ul>
${items}
      </ul>
    </nav>`;
}

function renderHeader({ locale, locales, localeMeta, helpCenterTitle, ui }) {
  const localeNav = renderLocaleNav(locales, locale, localeMeta, ui);
  return `<header class="page-header">
  <h1 id="help-center-title">${escapeHtml(helpCenterTitle)}</h1>
  ${localeNav}
  <div class="search-panel">
    <form id="help-search-form" class="search-form" role="search" aria-label="${escapeAttribute(ui.searchLabel)}">
      <label for="help-search">${escapeHtml(ui.searchLabel)}</label>
      <input id="help-search" name="q" type="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${escapeAttribute(ui.searchPlaceholder)}" aria-describedby="help-search-status">
      <button type="submit" id="help-search-submit">${escapeHtml(ui.searchButton)}</button>
      <button type="button" id="help-search-clear" hidden>${escapeHtml(ui.clearSearch)}</button>
    </form>
    <p id="help-search-status" class="search-status" role="status" aria-live="polite">${escapeHtml(ui.searchPrompt)}</p>
    <ol id="help-search-results" class="search-results" aria-label="${escapeAttribute(ui.searchResultsLabel)}"></ol>
    <noscript><p class="noscript">${escapeHtml(ui.searchNeedsScript)}</p></noscript>
  </div>
</header>`;
}

function renderToc(navGroups, ui) {
  const groupHtml = [];
  let index = 0;
  for (const group of navGroups) {
    const articles = Array.isArray(group?.articles) ? group.articles : [];
    if (articles.length === 0) continue;
    const headingId = `toc-group-${index}`;
    index += 1;
    const items = articles.map((item) => {
      const title = escapeHtml(item.title);
      const critical = item.criticalSafety === true
        ? ` <span class="badge badge-critical">${escapeHtml(ui.criticalSafety)}</span>`
        : '';
      return `          <li><a href="#${escapeAttribute(item.slug)}" dir="auto">${title}</a>${critical}</li>`;
    }).join('\n');
    groupHtml.push(`    <section class="toc-group" data-category="${escapeAttribute(group.id)}" aria-labelledby="${headingId}">
      <h3 id="${headingId}" dir="auto">${escapeHtml(group.label || group.id || '')}</h3>
      <ul>
${items}
      </ul>
    </section>`);
  }
  return `<nav class="toc" id="toc" aria-label="${escapeAttribute(ui.tocLabel)}">
  <h2 id="toc-title">${escapeHtml(ui.tocTitle)}</h2>
${groupHtml.join('\n')}
</nav>`;
}

function renderArticle(article, examples, ui, localeMeta, locale) {
  const slug = article.slug;
  const sections = Array.isArray(article.sections) ? article.sections : [];
  const sectionsHtml = sections.map((section) => {
    const deepLink = `${slug}#${section.id}`;
    const headingId = `section-heading-${slug}-${section.id}`;
    const heading = section.heading || ui.sectionFallback;
    return `      <section class="help-section" id="${escapeAttribute(deepLink)}" data-help-anchor="${escapeAttribute(section.id)}" data-help-deep-link="${escapeAttribute(deepLink)}" aria-labelledby="${escapeAttribute(headingId)}">
        <div class="section-heading-row">
          <h3 id="${escapeAttribute(headingId)}" dir="auto">${escapeHtml(heading)}</h3>
          <a class="anchor-link" href="#${escapeAttribute(deepLink)}" aria-label="${escapeAttribute(`${ui.permalinkLabel}: ${heading}`)}">#</a>
        </div>
        <p class="section-text" dir="auto">${escapeHtml(section.text)}</p>
      </section>`;
  }).join('\n');

  const badges = [];
  if (article.criticalSafety === true) {
    badges.push(`<span class="badge badge-critical">${escapeHtml(ui.criticalSafety)}</span>`);
  }
  for (const label of Array.isArray(article.labels) ? article.labels : []) {
    const localized = localizeLabel(localeMeta?.statusLabels?.[label], locale) || asString(label);
    if (localized) badges.push(`<span class="badge">${escapeHtml(localized)}</span>`);
  }
  const badgeHtml = badges.length > 0 ? `\n        <p class="article-meta">${badges.join(' ')}</p>` : '';

  let examplesHtml = '';
  if (Array.isArray(examples) && examples.length > 0) {
    const items = examples.map((example) => `          <li dir="auto" data-example-id="${escapeAttribute(example.id)}">${escapeHtml(example.text)}</li>`).join('\n');
    examplesHtml = `\n      <div class="examples">
        <p class="examples-title"><strong>${escapeHtml(ui.exampleLabel)}</strong></p>
        <ul>
${items}
        </ul>
      </div>`;
  }

  return `    <article class="help-article" id="${escapeAttribute(slug)}" data-help-article="${escapeAttribute(article.id)}" data-help-deep-link="${escapeAttribute(slug)}" aria-labelledby="article-title-${escapeAttribute(slug)}">
      <header class="article-header">
        <h2 id="article-title-${escapeAttribute(slug)}" dir="auto">${escapeHtml(article.title)}</h2>${badgeHtml}
      </header>
${sectionsHtml}${examplesHtml}
    </article>`;
}

function renderErrorCodeIndex(errorCodes, articleById, ui, locale) {
  if (!Array.isArray(errorCodes) || errorCodes.length === 0) {
    return `<section id="error-code-index" class="index" aria-labelledby="error-code-index-title">
    <h2 id="error-code-index-title">${escapeHtml(ui.errorIndexTitle)}</h2>
    <p>${escapeHtml(ui.noErrorCodes)}</p>
  </section>`;
  }
  const rows = errorCodes.map((entry) => {
    const article = articleById.get(entry.articleId);
    const title = article ? article.title : asString(entry.articleId);
    const deepLink = entry.deepLink || (article ? article.slug : '');
    const summary = localizeLabel(entry.summary, locale);
    const topic = deepLink
      ? `<a href="#${escapeAttribute(deepLink)}" dir="auto">${escapeHtml(title)}</a>`
      : escapeHtml(title);
    return `          <tr>
            <th scope="row" data-label="${escapeAttribute(ui.errorCodeColumn)}"><code class="identifier" dir="ltr">${escapeHtml(entry.code)}</code></th>
            <td data-label="${escapeAttribute(ui.errorMeaningColumn)}" dir="auto">${escapeHtml(summary)}</td>
            <td data-label="${escapeAttribute(ui.errorTopicColumn)}" dir="auto">${topic}</td>
          </tr>`;
  }).join('\n');
  return `<section id="error-code-index" class="index" aria-labelledby="error-code-index-title">
    <h2 id="error-code-index-title">${escapeHtml(ui.errorIndexTitle)}</h2>
    <div class="table-wrap">
      <table class="index-table">
        <thead>
          <tr><th scope="col">${escapeHtml(ui.errorCodeColumn)}</th><th scope="col">${escapeHtml(ui.errorMeaningColumn)}</th><th scope="col">${escapeHtml(ui.errorTopicColumn)}</th></tr>
        </thead>
        <tbody>
${rows}
        </tbody>
      </table>
    </div>
  </section>`;
}

function renderCapabilityIndex(flags, articleById, ui, locale, localeMeta) {
  if (!Array.isArray(flags) || flags.length === 0) {
    return `<section id="capability-index" class="index" aria-labelledby="capability-index-title">
    <h2 id="capability-index-title">${escapeHtml(ui.flagsTitle)}</h2>
    <p>${escapeHtml(ui.noFlags)}</p>
  </section>`;
  }
  const rows = flags.map((flag) => {
    const label = localizeLabel(flag.label, locale) || asString(flag.id);
    const status = localizeLabel(localeMeta?.statusLabels?.[flag.status], locale) || asString(flag.status);
    const article = articleById.get(flag.articleId);
    const title = article ? article.title : asString(flag.articleId);
    const deepLink = flag.deepLink || (article ? article.slug : '');
    const topic = deepLink
      ? `<a href="#${escapeAttribute(deepLink)}" dir="auto">${escapeHtml(title)}</a>`
      : escapeHtml(title);
    return `          <tr>
            <th scope="row" data-label="${escapeAttribute(ui.flagColumn)}"><span dir="auto">${escapeHtml(label)}</span> <code class="identifier" dir="ltr">${escapeHtml(flag.id)}</code></th>
            <td data-label="${escapeAttribute(ui.statusColumn)}" dir="auto">${escapeHtml(status)}</td>
            <td data-label="${escapeAttribute(ui.topicColumn)}" dir="auto">${topic}</td>
          </tr>`;
  }).join('\n');
  return `<section id="capability-index" class="index" aria-labelledby="capability-index-title">
    <h2 id="capability-index-title">${escapeHtml(ui.flagsTitle)}</h2>
    <p>${escapeHtml(ui.flagsNote)}</p>
    <div class="table-wrap">
      <table class="index-table">
        <thead>
          <tr><th scope="col">${escapeHtml(ui.flagColumn)}</th><th scope="col">${escapeHtml(ui.statusColumn)}</th><th scope="col">${escapeHtml(ui.topicColumn)}</th></tr>
        </thead>
        <tbody>
${rows}
        </tbody>
      </table>
    </div>
  </section>`;
}

function renderContextualIndex(entries, ui) {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  const items = entries.map((entry) => `      <li><span class="question-mark" aria-hidden="true">?</span> <a href="#${escapeAttribute(entry.deepLink)}" data-help-id="${escapeAttribute(entry.helpId)}" data-help-kind="${escapeAttribute(entry.kind)}" data-help-readonly="true" data-help-no-action="true" dir="auto">${escapeHtml(entry.name)}</a> <code class="identifier" dir="ltr">${escapeHtml(entry.helpId)}</code></li>`).join('\n');
  return `<section id="contextual-help-index" class="index" aria-labelledby="contextual-help-title" data-help-semantics="read-only" data-help-no-action="true">
    <h2 id="contextual-help-title">${escapeHtml(ui.contextualTitle)}</h2>
    <p>${escapeHtml(ui.contextualNote)}</p>
    <ul class="contextual-list">
${items}
    </ul>
  </section>`;
}

function contentSecurityPolicy() {
  return [
    "default-src 'none'",
    `script-src 'sha256-${hashBase64(HELP_STATIC_CLIENT_SCRIPT)}'`,
    `style-src 'sha256-${hashBase64(HELP_STATIC_STYLE)}'`,
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ');
}

// ---------------------------------------------------------------------------
// Page rendering
// ---------------------------------------------------------------------------

function buildPageState(bundle, source, locale, exportLocales, generatedAt) {
  const localeMeta = bundle.locale ?? {};
  const ui = buildUi(locale, localeMeta);
  const articles = Array.isArray(bundle.articles?.byLocale?.[locale])
    ? bundle.articles.byLocale[locale]
    : [];
  const navGroups = Array.isArray(bundle.navigation?.byLocale?.[locale])
    ? bundle.navigation.byLocale[locale]
    : [];
  const articleById = new Map(articles.map((article) => [article.id, article]));
  const extras = collectSourceExtras(source, locale, articles);
  const searchData = buildSearchData(locale, articles, extras, ui);
  return {
    locale,
    exportLocales,
    localeMeta,
    ui,
    articles,
    navGroups,
    articleById,
    errorCodes: Array.isArray(bundle.errorCodes) ? bundle.errorCodes : [],
    flags: Array.isArray(bundle.flags) ? bundle.flags : [],
    extras,
    searchData,
    helpCenterTitle: ui.helpCenter,
    direction: helpStaticDirection(locale),
    source: bundle.generatedFrom ?? null,
    generatedAt: typeof generatedAt === 'string' ? generatedAt : null,
  };
}

function renderPageHtml(state) {
  const {
    locale, exportLocales, localeMeta, ui, articles, navGroups, articleById,
    errorCodes, flags, extras, searchData, helpCenterTitle, direction, source, generatedAt,
  } = state;

  const articleHtml = articles.map((article) => renderArticle(
    article,
    extras.examplesByArticle.get(article.id) ?? [],
    ui,
    localeMeta,
    locale,
  )).join('\n');

  const sourceVersion = asString(source?.version);
  const sourceHash = asString(source?.sourceHash);
  const generatedHtml = generatedAt
    ? `\n    <p>${escapeHtml(ui.generatedAtLabel)}: <time datetime="${escapeAttribute(generatedAt)}">${escapeHtml(generatedAt)}</time></p>`
    : '';
  const sourceHtml = sourceVersion || sourceHash
    ? `\n    <p><span>${escapeHtml(ui.sourceLabel)}</span> <span class="identifier" dir="ltr">v${escapeHtml(sourceVersion)}</span>${sourceHash ? ` \u00b7 <code class="identifier" dir="ltr">${escapeHtml(sourceHash)}</code>` : ''}</p>`
    : '';
  const searchJson = escapeJsonForScript(JSON.stringify(searchData));
  const csp = contentSecurityPolicy();

  return `<!doctype html>
<html lang="${escapeAttribute(locale)}" dir="${direction}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(helpCenterTitle)}</title>
<style>${HELP_STATIC_STYLE}</style>
</head>
<body id="top" data-help-page="${HELP_STATIC_PAGE_SCHEMA}" data-help-locale="${escapeAttribute(locale)}" data-help-semantics="read-only" data-help-no-action="true" data-help-invokes-described-action="false">
<a class="skip-link" href="#main">${escapeHtml(ui.skipToContent)}</a>
${renderHeader({ locale, locales: exportLocales, localeMeta, helpCenterTitle, ui })}
${renderToc(navGroups, ui)}
<main id="main" tabindex="-1" aria-label="${escapeAttribute(ui.mainLabel)}">
  <p class="semantics" role="note" data-help-semantics="read-only" data-help-no-action="true">${escapeHtml(ui.semantics)}</p>
${articleHtml}
${renderErrorCodeIndex(errorCodes, articleById, ui, locale)}
${renderCapabilityIndex(flags, articleById, ui, locale, localeMeta)}
${renderContextualIndex(extras.contextualEntries, ui)}
</main>
<footer class="page-footer">
    <p>${escapeHtml(ui.footerNote)}</p>${sourceHtml}${generatedHtml}
    <p><a href="#top">${escapeHtml(ui.backToTop)}</a></p>
</footer>
<script type="application/json" id="help-search-index">${searchJson}</script>
<script>${HELP_STATIC_CLIENT_SCRIPT}</script>
</body>
</html>
`;
}

function buildPage(bundle, source, locale, exportLocales, generatedAt) {
  const state = buildPageState(bundle, source, locale, exportLocales, generatedAt);
  const content = renderPageHtml(state);
  return {
    name: `${locale}/index.html`,
    mediaType: 'text/html; charset=utf-8',
    locale,
    direction: state.direction,
    content,
  };
}

function withDigest(file) {
  return {
    ...file,
    bytes: TEXT_ENCODER.encode(file.content).length,
    sha256: sha256Hex(file.content),
  };
}

function stripContent(file) {
  const { content: _content, ...descriptor } = file;
  return descriptor;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function testPattern(pattern, text) {
  const flags = String(pattern.re.flags).replace(/g/g, '');
  try {
    return new RegExp(pattern.re.source, flags).test(text);
  } catch {
    return pattern.re.test(text);
  }
}

const CLIENT_SCRIPT_FORBIDDEN = Object.freeze([
  ['fetch', /\bfetch\s*\(/],
  ['xmlhttprequest', /\bXMLHttpRequest\b/],
  ['websocket', /\bWebSocket\b/],
  ['eventsource', /\bEventSource\b/],
  ['sendbeacon', /\bsendBeacon\b/],
  ['importscripts', /\bimportScripts\b/],
  ['window-open', /\bwindow\.open\s*\(/],
  ['location-assign', /\blocation\.(?:assign|replace)\s*\(/],
  ['location-href-set', /\blocation\.href\s*=/],
  ['innerhtml', /\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b/],
  ['document-write', /\bdocument\.write\s*\(/],
  ['eval', /\beval\s*\(|\bnew\s+Function\s*\(/],
  ['storage', /\b(?:local|session)Storage\b/],
  ['cookie', /\bdocument\.cookie\b/],
]);

function checksFromFailures(failures) {
  const checks = {};
  for (const group of VALIDATION_GROUPS) checks[group] = true;
  for (const failure of failures) {
    if (failure && Object.prototype.hasOwnProperty.call(checks, failure.group)) checks[failure.group] = false;
  }
  return checks;
}

function validationSummary(failures, warnings, extra = {}) {
  const byCode = {};
  for (const failure of failures) byCode[failure.code] = (byCode[failure.code] ?? 0) + 1;
  return {
    schema: HELP_STATIC_VALIDATION_SCHEMA,
    ok: failures.length === 0,
    valid: failures.length === 0,
    checks: checksFromFailures(failures),
    failures,
    warnings,
    summary: {
      failures: failures.length,
      warnings: warnings.length,
      byCode,
      ...extra,
    },
  };
}

// A small quote-aware start-tag scanner. It lets validation inspect real
// attribute names/values without being fooled by an escaped `<svg onload=...>`
// that appears inside a quoted `aria-label` value.
function forEachStartTag(markup, visit) {
  let index = 0;
  while (index < markup.length) {
    const open = markup.indexOf('<', index);
    if (open === -1) return;
    if (!/[A-Za-z]/.test(markup[open + 1] ?? '')) {
      index = open + 1;
      continue;
    }
    let end = open + 1;
    let quote = null;
    while (end < markup.length) {
      const character = markup[end];
      if (quote) {
        if (character === quote) quote = null;
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (character === '>') {
        break;
      }
      end += 1;
    }
    if (end >= markup.length) return;
    const raw = markup.slice(open, end + 1);
    const nameMatch = /^<([A-Za-z][A-Za-z0-9:-]*)/.exec(raw);
    if (nameMatch) {
      const attrs = [];
      let cursor = nameMatch[0].length;
      while (cursor < raw.length) {
        while (cursor < raw.length && /\s/.test(raw[cursor])) cursor += 1;
        if (cursor >= raw.length || raw[cursor] === '>' || raw[cursor] === '/') break;
        const nameStart = cursor;
        while (cursor < raw.length && !/[\s=/>]/.test(raw[cursor])) cursor += 1;
        const attrName = raw.slice(nameStart, cursor).toLowerCase();
        while (cursor < raw.length && /\s/.test(raw[cursor])) cursor += 1;
        let value = null;
        if (raw[cursor] === '=') {
          cursor += 1;
          while (cursor < raw.length && /\s/.test(raw[cursor])) cursor += 1;
          if (raw[cursor] === '"' || raw[cursor] === "'") {
            const quoteCharacter = raw[cursor];
            cursor += 1;
            const valueStart = cursor;
            while (cursor < raw.length && raw[cursor] !== quoteCharacter) cursor += 1;
            value = raw.slice(valueStart, cursor);
            cursor += 1;
          } else {
            const valueStart = cursor;
            while (cursor < raw.length && !/[\s>]/.test(raw[cursor])) cursor += 1;
            value = raw.slice(valueStart, cursor);
          }
        }
        if (attrName) attrs.push({ name: attrName, value });
      }
      visit({ tagName: nameMatch[1].toLowerCase(), attrs, raw });
    }
    index = end + 1;
  }
}

function validateHtmlDocument(name, content, locales, add) {
  const localeMatch = HTML_FILE_RE.exec(name);
  const locale = localeMatch ? localeMatch[1] : null;
  if (!locale) add('structure', 'unsafe-file-name', { file: name });
  if (!/^<!doctype html>/i.test(content)) add('structure', 'missing-doctype', { file: name });

  const htmlTag = /<html\b([^>]*)>/i.exec(content);
  if (!htmlTag) {
    add('structure', 'missing-html-root', { file: name });
  } else {
    const attrs = htmlTag[1];
    const lang = /\blang="([^"]*)"/i.exec(attrs);
    const dir = /\bdir="([^"]*)"/i.exec(attrs);
    if (!lang) add('locale', 'missing-lang', { file: name });
    else if (locale && lang[1] !== locale) add('locale', 'lang-mismatch', { file: name, expected: locale, actual: lang[1] });
    const expectedDir = helpStaticDirection(locale ?? lang?.[1] ?? 'en');
    if (!dir) add('locale', 'missing-dir', { file: name });
    else if (dir[1] !== expectedDir) add('locale', 'direction-mismatch', { file: name, expected: expectedDir, actual: dir[1] });
  }

  const cspMatch = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/i.exec(content);
  const styleMatch = /<style>([\s\S]*?)<\/style>/.exec(content);
  const styleContent = styleMatch ? styleMatch[1] : '';
  const clientMatch = /<script>([\s\S]*?)<\/script>/.exec(content);
  if (!styleMatch) add('structure', 'missing-style', { file: name });
  if (!clientMatch) add('script', 'missing-client-script', { file: name });

  if (!cspMatch) {
    add('csp', 'missing-csp', { file: name });
  } else {
    const csp = cspMatch[1];
    for (const required of ["default-src 'none'", "connect-src 'none'", "base-uri 'none'", "form-action 'none'", "object-src 'none'"]) {
      if (!csp.includes(required)) add('csp', 'weak-csp', { file: name, directive: required });
    }
    if (/unsafe-inline|unsafe-eval|https?:|\*/i.test(csp)) add('csp', 'weak-csp', { file: name, reason: 'unsafe-source' });
    const scriptSrc = /(?:^|;)\s*script-src\s+([^;]+)/i.exec(csp);
    const styleSrc = /(?:^|;)\s*style-src\s+([^;]+)/i.exec(csp);
    const scriptHash = scriptSrc ? /^'sha256-([A-Za-z0-9+/=]+)'$/.exec(scriptSrc[1].trim()) : null;
    const styleHash = styleSrc ? /^'sha256-([A-Za-z0-9+/=]+)'$/.exec(styleSrc[1].trim()) : null;
    if (!scriptHash) add('csp', 'weak-csp', { file: name, directive: 'script-src' });
    if (!styleHash) add('csp', 'weak-csp', { file: name, directive: 'style-src' });
    if (styleMatch && styleHash && hashBase64(styleContent) !== styleHash[1]) {
      add('csp', 'csp-hash-mismatch', { file: name, element: 'style' });
    }
    if (clientMatch && scriptHash && hashBase64(clientMatch[1]) !== scriptHash[1]) {
      add('csp', 'csp-hash-mismatch', { file: name, element: 'script' });
    }
  }

  const markup = content
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '');

  const startTags = [];
  forEachStartTag(markup, (tag) => startTags.push(tag));
  let hasInlineHandler = false;
  let hasStyleAttribute = false;
  let hasUnsafeScheme = false;
  let hasRemoteScript = false;
  let hasFormAction = false;
  let hasFormActionAttribute = false;
  for (const tag of startTags) {
    if (tag.tagName === 'script' && tag.attrs.some((attr) => attr.name === 'src')) hasRemoteScript = true;
    if (tag.tagName === 'form' && tag.attrs.some((attr) => attr.name === 'action')) hasFormAction = true;
    for (const attr of tag.attrs) {
      if (/^on[a-z]/.test(attr.name)) hasInlineHandler = true;
      if (attr.name === 'style') hasStyleAttribute = true;
      if (attr.name === 'formaction') hasFormActionAttribute = true;
      if (['href', 'src', 'action', 'formaction', 'xlink:href'].includes(attr.name)
        && typeof attr.value === 'string'
        && /^\s*(?:javascript|vbscript|data):/i.test(attr.value)) {
        hasUnsafeScheme = true;
      }
    }
  }

  if (/(?:https?|ftp|file|ws|wss):\/\//i.test(content)) add('external', 'external-url', { file: name });
  if (hasRemoteScript) add('external', 'remote-script', { file: name });
  if (/<link\b/i.test(markup)) add('external', 'forbidden-link-element', { file: name });
  if (/<(?:iframe|object|embed|base)\b/i.test(markup)) add('external', 'forbidden-element', { file: name });
  if (/<meta\b[^>]*http-equiv\s*=\s*["']?refresh/i.test(markup)) add('external', 'meta-refresh', { file: name });
  if (/\b(?:href|src|action|formaction)\s*=\s*["']\/\//i.test(markup)) add('external', 'protocol-relative-url', { file: name });
  if (/@import/i.test(styleContent)) add('external', 'css-import', { file: name });
  if (/\burl\s*\(/i.test(styleContent)) add('external', 'css-url', { file: name });

  if (hasInlineHandler) add('handlers', 'inline-handler', { file: name });
  if (hasStyleAttribute) add('handlers', 'inline-style-attribute', { file: name });
  if (hasUnsafeScheme) add('handlers', 'unsafe-url-scheme', { file: name });

  const scriptTagCount = (content.match(/<script\b/gi) || []).length;
  if (scriptTagCount !== 2) add('script', 'script-count', { file: name, expected: 2, actual: scriptTagCount });
  const styleTagCount = (content.match(/<style\b/gi) || []).length;
  if (styleTagCount !== 1) add('script', 'style-count', { file: name, expected: 1, actual: styleTagCount });

  const formMatch = /<form\b[^>]*\bid="help-search-form"[^>]*>[\s\S]*?<\/form>/i.exec(markup);
  if (!formMatch) add('actions', 'missing-search-form', { file: name });
  const formTagCount = (markup.match(/<form\b/gi) || []).length;
  if (formTagCount !== 1) add('actions', 'unexpected-form', { file: name, count: formTagCount });
  if (formMatch) {
    const withoutSearch = markup.replace(formMatch[0], '');
    if (/<button\b/i.test(withoutSearch)) add('actions', 'action-button', { file: name });
    if (/<form\b/i.test(withoutSearch)) add('actions', 'unexpected-form', { file: name });
    const formOpenEnd = formMatch[0].indexOf('>');
    const formOpen = formOpenEnd === -1 ? '' : formMatch[0].slice(0, formOpenEnd + 1);
    if (!/\brole="search"/i.test(formOpen)) add('semantics', 'search-role', { file: name });
    if (!/\baria-label="/i.test(formOpen)) add('semantics', 'search-label', { file: name });
    if (hasFormAction) add('actions', 'form-action', { file: name });
  }
  if (/\brole="button"/i.test(markup)) add('actions', 'role-button', { file: name });
  if (hasFormActionAttribute) add('actions', 'formaction-attribute', { file: name });

  const ids = new Set();
  for (const match of markup.matchAll(/\sid="([^"]*)"/g)) {
    const id = match[1];
    if (!id) add('links', 'empty-id', { file: name });
    else if (ids.has(id)) add('links', 'duplicate-id', { file: name, id });
    else ids.add(id);
  }
  for (const match of markup.matchAll(/\shref="([^"]*)"/g)) {
    const href = match[1];
    if (href.startsWith('#')) {
      const target = href.slice(1);
      if (!target || !ids.has(target)) add('links', 'broken-internal-link', { file: name, href });
    } else if (/^\.\.\/[a-z0-9-]+\/index\.html$/i.test(href)) {
      const targetLocale = href.slice(3, -'/index.html'.length);
      if (!locales.includes(targetLocale)) add('links', 'broken-locale-link', { file: name, href });
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) {
      add('external', 'external-link', { file: name, href });
    } else {
      add('links', 'unexpected-link', { file: name, href });
    }
  }

  if (!/<a\b[^>]*\bclass="skip-link"[^>]*\bhref="#main"/i.test(markup)) add('semantics', 'missing-skip-link', { file: name });
  const mainMatch = /<main\b[^>]*\bid="main"[^>]*>/i.exec(markup);
  if (!mainMatch) add('semantics', 'missing-main', { file: name });
  else if (!/\btabindex="-1"/i.test(mainMatch[0])) add('semantics', 'missing-main-tabindex', { file: name });
  if (!/<nav\b[^>]*\baria-label="[^"]+"/i.test(markup)) add('semantics', 'missing-nav-label', { file: name });
  if (!/\baria-label="[^"]+"/i.test(markup)) add('semantics', 'missing-aria-label', { file: name });
  if (!markup.includes('data-help-semantics="read-only"') || !markup.includes('data-help-no-action="true"')) {
    add('semantics', 'missing-readonly-semantics', { file: name });
  }
  const h1Count = (markup.match(/<h1\b/gi) || []).length;
  if (h1Count !== 1) add('semantics', 'h1-count', { file: name, actual: h1Count });
  if (!/<h2\b/i.test(markup)) add('semantics', 'missing-h2', { file: name });
  if (!/<h3\b/i.test(markup)) add('semantics', 'missing-h3', { file: name });
  if (!styleContent.includes(':focus-visible')) add('semantics', 'missing-focus-styles', { file: name });
  if (!styleContent.includes('prefers-reduced-motion')) add('semantics', 'missing-reduced-motion', { file: name });
  if (!styleContent.includes('prefers-color-scheme')) add('semantics', 'missing-color-scheme', { file: name });
  if (!/<p\b[^>]*\bid="help-search-status"[^>]*\brole="status"[^>]*\baria-live="polite"/i.test(markup)) {
    add('semantics', 'missing-search-status', { file: name });
  }
  if (!/<label\b[^>]*\bfor="help-search"/i.test(markup)) add('semantics', 'missing-search-label', { file: name });

  const articleIds = new Set();
  for (const match of markup.matchAll(/<article\b[^>]*\sdata-help-article="([^"]*)"/g)) articleIds.add(match[1]);

  const searchMatch = /<script type="application\/json" id="help-search-index">([\s\S]*?)<\/script>/.exec(content);
  if (!searchMatch) {
    add('search', 'missing-search-index', { file: name });
  } else {
    const raw = searchMatch[1];
    if (raw.includes('<')) add('search', 'unsafe-search-index', { file: name });
    let searchData = null;
    try {
      searchData = JSON.parse(raw);
    } catch {
      add('search', 'invalid-search-index', { file: name });
    }
    if (searchData !== null) {
      if (!isRecord(searchData)) {
        add('search', 'invalid-search-index', { file: name });
      } else {
        if (searchData.schema !== HELP_STATIC_SEARCH_SCHEMA) add('search', 'invalid-search-index', { file: name, field: 'schema' });
        if (locale && searchData.locale !== locale) add('search', 'search-locale-mismatch', { file: name, expected: locale, actual: searchData.locale ?? null });
        if (!Array.isArray(searchData.documents)) {
          add('search', 'invalid-search-index', { file: name, field: 'documents' });
        } else {
          const articleCount = (markup.match(/<article\b/gi) || []).length;
          if (searchData.documents.length !== articleCount) {
            add('search', 'search-document-count', { file: name, expected: articleCount, actual: searchData.documents.length });
          }
          for (const doc of searchData.documents) {
            if (!isRecord(doc) || typeof doc.id !== 'string' || typeof doc.slug !== 'string' || typeof doc.title !== 'string' || !Array.isArray(doc.sections)) {
              add('search', 'invalid-search-document', { file: name });
              continue;
            }
            if (!articleIds.has(doc.id)) add('search', 'search-document-unmatched', { file: name, articleId: doc.id });
          }
        }
      }
    }
  }

  if (clientMatch) {
    const clientSource = clientMatch[1];
    if (!clientSource.includes('addEventListener')) add('script', 'client-script-inert', { file: name });
    for (const [api, pattern] of CLIENT_SCRIPT_FORBIDDEN) {
      if (pattern.test(clientSource)) add('script', 'unsafe-client-script', { file: name, api });
    }
  }

  return { ids };
}

function scanSecrets(text, fileName, add) {
  for (const pattern of HELP_BUNDLE_SECRET_PATTERNS) {
    if (testPattern(pattern, text)) add('secrets', 'secret-pattern', { file: fileName, detector: pattern.id });
  }
  for (const pattern of HELP_BUNDLE_PRIVATE_PATH_PATTERNS) {
    if (testPattern(pattern, text)) add('secrets', 'private-path', { file: fileName, detector: pattern.id });
  }
}

function validateContentFiles(files, locales) {
  const failures = [];
  const add = (group, code, details = {}) => failures.push({ group, code, ...details });
  const htmlFiles = [];
  for (const file of files) {
    if (!isRecord(file) || typeof file.name !== 'string' || typeof file.content !== 'string') {
      add('structure', 'invalid-file', {});
      continue;
    }
    if (file.name.endsWith('.html')) htmlFiles.push(file);
    if (file.sha256 !== sha256Hex(file.content)) add('hash', 'file-hash-mismatch', { file: file.name });
    if (file.bytes !== TEXT_ENCODER.encode(file.content).length) add('hash', 'file-size-mismatch', { file: file.name });
  }
  if (htmlFiles.length === 0) add('structure', 'missing-html', {});
  for (const file of htmlFiles) validateHtmlDocument(file.name, file.content, locales, add);
  for (const file of files) {
    if (isRecord(file) && typeof file.content === 'string') scanSecrets(file.content, file.name, add);
  }
  return validationSummary(failures, [], { files: files.length, htmlFiles: htmlFiles.length });
}

/**
 * Recompute every manifest hash and re-run the content safety checks against an
 * export result (or a tampered copy). Does not trust `exportResult.validation`
 * or `exportResult.manifest.validation`. Returns a validation result with
 * stable failure codes; it never mutates the input.
 */
export function verifyHelpStaticExport(exportResult) {
  const failures = [];
  const add = (group, code, details = {}) => failures.push({ group, code, ...details });
  if (!isRecord(exportResult)) {
    add('structure', 'invalid-export', { field: 'export' });
    return validationSummary(failures, [], { files: 0, htmlFiles: 0 });
  }
  if (exportResult.schema !== HELP_STATIC_SCHEMA) add('structure', 'invalid-export', { field: 'schema', actual: exportResult.schema ?? null });
  if (exportResult.version !== HELP_STATIC_VERSION) add('structure', 'invalid-export', { field: 'version', actual: exportResult.version ?? null });

  const manifest = exportResult.manifest;
  if (!isRecord(manifest)) {
    add('manifest', 'missing-manifest');
  } else {
    if (manifest.schema !== HELP_STATIC_MANIFEST_SCHEMA) add('manifest', 'invalid-manifest', { field: 'schema', actual: manifest.schema ?? null });
    if (manifest.version !== HELP_STATIC_VERSION) add('manifest', 'invalid-manifest', { field: 'version', actual: manifest.version ?? null });
    if (manifest.algorithm !== 'sha256') add('manifest', 'unsupported-hash-algorithm', { actual: manifest.algorithm ?? null });
  }

  const files = Array.isArray(exportResult.files) ? exportResult.files : null;
  const map = new Map();
  if (!files) {
    add('structure', 'missing-files');
  } else {
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      if (!isRecord(file) || typeof file.name !== 'string' || typeof file.content !== 'string') {
        add('structure', 'invalid-file', { index });
        continue;
      }
      if (map.has(file.name)) {
        add('manifest', 'duplicate-file', { file: file.name });
        continue;
      }
      map.set(file.name, file);
      if (!isSafeStaticFileName(file.name)) add('manifest', 'unsafe-file-name', { file: file.name });
      const actualSha = sha256Hex(file.content);
      if (file.sha256 !== actualSha) add('hash', 'file-hash-mismatch', { file: file.name, expected: file.sha256 ?? null, actual: actualSha });
      const actualBytes = TEXT_ENCODER.encode(file.content).length;
      if (file.bytes !== actualBytes) add('hash', 'file-size-mismatch', { file: file.name, expected: file.bytes ?? null, actual: actualBytes });
    }
  }

  const manifestFile = map.get(HELP_STATIC_MANIFEST_FILE);
  if (!manifestFile) add('manifest', 'missing-manifest-file', { file: HELP_STATIC_MANIFEST_FILE });
  if (manifestFile) {
    let parsed;
    try {
      parsed = JSON.parse(manifestFile.content);
    } catch {
      add('manifest', 'invalid-manifest-file', { file: HELP_STATIC_MANIFEST_FILE, reason: 'invalid-json' });
      parsed = undefined;
    }
    if (parsed !== undefined && isRecord(manifest)) {
      let equal = false;
      try {
        equal = canonicalJson(parsed) === canonicalJson(manifest);
      } catch {
        equal = false;
      }
      if (!equal) add('manifest', 'manifest-file-mismatch', { file: HELP_STATIC_MANIFEST_FILE });
    }
  }

  const manifestNames = new Set();
  if (isRecord(manifest) && Array.isArray(manifest.files)) {
    for (let index = 0; index < manifest.files.length; index += 1) {
      const entry = manifest.files[index];
      if (!isRecord(entry) || typeof entry.name !== 'string') {
        add('manifest', 'invalid-manifest', { field: `files[${index}]` });
        continue;
      }
      if (manifestNames.has(entry.name)) add('manifest', 'duplicate-manifest-entry', { file: entry.name });
      manifestNames.add(entry.name);
      if (entry.name === HELP_STATIC_MANIFEST_FILE) add('manifest', 'manifest-self-listed', { file: HELP_STATIC_MANIFEST_FILE });
      const file = map.get(entry.name);
      if (!file) {
        add('manifest', 'missing-file', { file: entry.name });
        continue;
      }
      const actualSha = sha256Hex(file.content);
      const actualBytes = TEXT_ENCODER.encode(file.content).length;
      if (entry.sha256 !== actualSha) add('hash', 'manifest-entry-mismatch', { file: entry.name, field: 'sha256' });
      if (entry.bytes !== actualBytes) add('hash', 'manifest-entry-mismatch', { file: entry.name, field: 'bytes' });
      if (entry.mediaType !== file.mediaType) add('manifest', 'manifest-entry-mismatch', { file: entry.name, field: 'mediaType' });
    }
    for (const name of map.keys()) {
      if (name !== HELP_STATIC_MANIFEST_FILE && !manifestNames.has(name)) add('manifest', 'unlisted-file', { file: name });
    }
  } else if (isRecord(manifest)) {
    add('manifest', 'invalid-manifest', { field: 'files' });
  }

  if (isRecord(manifest)) {
    if (!isRecord(manifest.validation)) {
      add('manifest', 'missing-validation');
    } else {
      if (manifest.validation.schema !== HELP_STATIC_VALIDATION_SCHEMA) add('manifest', 'invalid-manifest', { field: 'validation.schema' });
      if (manifest.validation.ok !== true) add('manifest', 'manifest-validation-claim', { field: 'validation.ok' });
    }
    if (manifest.locales !== undefined && !Array.isArray(manifest.locales)) add('manifest', 'invalid-manifest', { field: 'locales' });
  }

  const locales = isRecord(manifest) && Array.isArray(manifest.locales)
    ? manifest.locales.filter((value) => typeof value === 'string')
    : [];
  const htmlFiles = [...map.values()].filter((file) => typeof file.name === 'string' && file.name.endsWith('.html'));
  if (htmlFiles.length === 0 && files) add('structure', 'missing-html');
  for (const file of htmlFiles) validateHtmlDocument(file.name, file.content, locales, add);
  for (const [name, file] of map) scanSecrets(file.content, name, add);

  if (isRecord(manifest) && isRecord(manifest.counts) && Array.isArray(manifest.files)) {
    if (manifest.counts.files !== undefined && manifest.counts.files !== manifest.files.length) {
      add('manifest', 'counts-mismatch', { field: 'files', expected: manifest.files.length, actual: manifest.counts.files });
    }
    if (manifest.counts.pages !== undefined && manifest.counts.pages !== htmlFiles.length) {
      add('manifest', 'counts-mismatch', { field: 'pages', expected: htmlFiles.length, actual: manifest.counts.pages });
    }
  }

  const warnings = isRecord(manifest) && isRecord(manifest.validation) && Array.isArray(manifest.validation.warnings)
    ? manifest.validation.warnings.map((warning) => (isRecord(warning) ? { ...warning } : warning))
    : [];
  return validationSummary(failures, warnings, { files: files ? files.length : 0, htmlFiles: htmlFiles.length });
}

function isSafeStaticFileName(name) {
  if (typeof name !== 'string' || !name || name.length > 512) return false;
  if (name === HELP_STATIC_MANIFEST_FILE) return true;
  return HTML_FILE_RE.test(name);
}

// ---------------------------------------------------------------------------
// Public renderers
// ---------------------------------------------------------------------------

/**
 * Render one standalone offline HTML file for one declared locale. The return
 * value is a file descriptor with `content` (the HTML string), `bytes` and
 * `sha256`; no file is written.
 */
export function renderHelpStaticPage(input, locale, options = {}) {
  const config = normalizeOptions(options);
  if (typeof locale !== 'string' || !LOCALE_RE.test(locale)) {
    throw new HelpStaticRendererError('help-static/invalid-locale', 'locale must be a BCP-47-like tag such as en or ar');
  }
  const { bundle, source } = resolveInput(input, config);
  const allLocales = resolveLocales(bundle);
  if (!allLocales.includes(locale)) {
    throw new HelpStaticRendererError('help-static/unknown-locale', 'locale is not declared by the help bundle', { locale });
  }
  const exportLocales = config.locales === undefined ? allLocales : resolveLocales(bundle, config.locales);
  if (!exportLocales.includes(locale)) {
    throw new HelpStaticRendererError('help-static/unknown-locale', 'requested locale is not part of options.locales', { locale });
  }
  assertSafeAnchors(bundle, exportLocales.includes(locale) ? [locale] : []);
  const generatedAt = config.generatedAt !== undefined
    ? config.generatedAt
    : (typeof bundle.generatedAt === 'string' ? bundle.generatedAt : null);
  const file = withDigest(buildPage(bundle, source, locale, exportLocales, generatedAt));
  const validation = validateContentFiles([file], exportLocales);
  if (!validation.ok) {
    throw new HelpStaticRendererError('help-static/validation-failed', 'rendered help page failed validation', {
      failures: validation.failures,
    });
  }
  return {
    schema: HELP_STATIC_PAGE_SCHEMA,
    version: HELP_STATIC_VERSION,
    validation,
    ...file,
  };
}

/**
 * Render the complete deterministic static export (one HTML page per locale plus
 * manifest.json). Pure: returns strings and hashes; never writes files.
 *
 * @param {object} input help source (`shall.help.source.v1`) or help bundle
 * @param {{locales?: string[], generatedAt?: string, source?: object}} [options]
 *   `source` may accompany a bundle to add source-only synthetic examples and
 *   contextual-help entries (its hash must match the bundle).
 */
export function renderHelpStaticSite(input, options = {}) {
  const config = normalizeOptions(options);
  if (config.generatedAt !== undefined && typeof config.generatedAt !== 'string') {
    throw new HelpStaticRendererError('help-static/invalid-options', 'options.generatedAt must be a string when provided');
  }
  const { bundle, source, bundleValidation } = resolveInput(input, config);
  const locales = resolveLocales(bundle, config.locales);
  assertSafeAnchors(bundle, locales);

  const generatedAt = config.generatedAt !== undefined
    ? config.generatedAt
    : (typeof bundle.generatedAt === 'string' ? bundle.generatedAt : null);
  const pages = locales.map((locale) => withDigest(buildPage(bundle, source, locale, locales, generatedAt)));
  const contentValidation = validateContentFiles(pages, locales);
  if (!contentValidation.ok) {
    throw new HelpStaticRendererError('help-static/validation-failed', 'rendered help export failed validation', {
      failures: contentValidation.failures,
    });
  }
  const articlesPerLocale = {};
  let searchDocuments = 0;
  for (const locale of locales) {
    const articles = Array.isArray(bundle.articles.byLocale[locale]) ? bundle.articles.byLocale[locale] : [];
    articlesPerLocale[locale] = articles.length;
    searchDocuments += articles.length;
  }
  const contentFiles = pages.map(stripContent);
  const warnings = Array.isArray(bundleValidation.warnings) ? bundleValidation.warnings : [];

  const manifest = {
    schema: HELP_STATIC_MANIFEST_SCHEMA,
    version: HELP_STATIC_VERSION,
    algorithm: 'sha256',
    generatedAt,
    locales: [...locales],
    defaultLocale: bundle.locale?.defaultLocale ?? locales[0],
    fallbackLocale: bundle.locale?.fallbackLocale ?? bundle.locale?.defaultLocale ?? locales[0],
    source: {
      schema: bundle.generatedFrom?.schema ?? null,
      version: bundle.generatedFrom?.version ?? null,
      sourceHash: bundle.generatedFrom?.sourceHash ?? null,
      sourceStatus: bundle.generatedFrom?.sourceStatus ?? null,
      updatedAt: bundle.generatedFrom?.updatedAt ?? null,
      behaviorBaseline: bundle.generatedFrom?.behaviorBaseline ?? null,
    },
    bundleExportDigest: bundle.manifest?.exportDigest ?? null,
    helpCapability: HELP_STATIC_CAPABILITIES,
    files: contentFiles,
    counts: {
      files: contentFiles.length,
      pages: pages.length,
      locales: locales.length,
      articlesPerLocale,
      searchDocuments,
      errorCodes: Array.isArray(bundle.errorCodes) ? bundle.errorCodes.length : 0,
      flags: Array.isArray(bundle.flags) ? bundle.flags.length : 0,
    },
    validation: {
      schema: HELP_STATIC_VALIDATION_SCHEMA,
      ok: contentValidation.ok,
      checks: contentValidation.checks,
      failures: contentValidation.failures,
      warnings,
      summary: { ...contentValidation.summary, warnings: warnings.length },
    },
  };

  const manifestFile = withDigest({
    name: HELP_STATIC_MANIFEST_FILE,
    mediaType: 'application/json; charset=utf-8',
    content: canonicalJson(manifest),
  });

  const result = {
    schema: HELP_STATIC_SCHEMA,
    version: HELP_STATIC_VERSION,
    locales: [...locales],
    defaultLocale: manifest.defaultLocale,
    generatedAt,
    helpCapability: HELP_STATIC_CAPABILITIES,
    files: [...pages, manifestFile],
    manifest,
    validation: null,
  };
  result.validation = verifyHelpStaticExport(result);
  if (!result.validation.ok) {
    throw new HelpStaticRendererError('help-static/validation-failed', 'rendered help export failed verification', {
      failures: result.validation.failures,
    });
  }
  return result;
}
