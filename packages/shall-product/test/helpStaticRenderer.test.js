// V10 H01/H05 — fixture tests for the pure deterministic standalone offline
// help static export renderer.
//
// The versioned help JSON is read here by the test only. The renderer never
// reads a file, never calls the network, never reads a clock and never writes
// generated HTML to a real file.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  HELP_STATIC_SCHEMA,
  HELP_STATIC_PAGE_SCHEMA,
  HELP_STATIC_VERSION,
  HELP_STATIC_MANIFEST_SCHEMA,
  HELP_STATIC_VALIDATION_SCHEMA,
  HELP_STATIC_SEARCH_SCHEMA,
  HELP_STATIC_MANIFEST_FILE,
  HELP_STATIC_CAPABILITIES,
  HELP_STATIC_UI_TEXT,
  HelpStaticRendererError,
  escapeHtml,
  helpStaticDirection,
  renderHelpStaticPage,
  renderHelpStaticSite,
  verifyHelpStaticExport,
} from '../src/helpStaticRenderer.js';
import { buildHelpBundle, sha256Hex, canonicalJson } from '../src/helpBundle.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SOURCE_PATH = path.join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const MODULE_PATH = path.join(REPO_ROOT, 'packages/shall-product/src/helpStaticRenderer.js');
const SOURCE = JSON.parse(readFileSync(SOURCE_PATH, 'utf8'));
const MODULE_TEXT = readFileSync(MODULE_PATH, 'utf8');

let cachedSite = null;
let cachedBundle = null;

function baseSite() {
  if (!cachedSite) cachedSite = renderHelpStaticSite(SOURCE);
  return cachedSite;
}

function baseBundle() {
  if (!cachedBundle) cachedBundle = buildHelpBundle(SOURCE);
  return cachedBundle;
}

function fileOf(site, name) {
  const file = site.files.find((entry) => entry.name === name);
  assert.ok(file, `file ${name} exists`);
  return file;
}

function htmlOf(site, locale) {
  return fileOf(site, `${locale}/index.html`).content;
}

function searchDataOf(html) {
  const match = /<script type="application\/json" id="help-search-index">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(match, 'search index data script exists');
  return JSON.parse(match[1]);
}

function clientScriptOf(html) {
  const match = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(match, 'client script exists');
  return match[1];
}

function idsOf(html) {
  return new Set([...html.matchAll(/\sid="([^"]*)"/g)].map((match) => match[1]));
}

function hrefsOf(html) {
  return [...html.matchAll(/\shref="([^"]*)"/g)].map((match) => match[1]);
}

function cspOf(html) {
  const match = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html);
  assert.ok(match, 'CSP meta exists');
  return match[1];
}

function base64Sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('base64');
}

function errorIndexOf(html) {
  const start = html.indexOf('<section id="error-code-index"');
  assert.notEqual(start, -1, 'error-code index exists');
  return html.slice(start, html.indexOf('</section>', start) + '</section>'.length);
}

function localeLinksOf(html) {
  return [...html.matchAll(/\shref="(\.\.\/[a-z0-9-]+\/index\.html)"/g)].map((match) => match[1]);
}

function withoutAttributeValues(html) {
  return html.replace(/="[^"]*"/g, '=""');
}

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.textContent = '';
    this.value = '';
    this.className = '';
    this.hidden = false;
    this.firstChild = null;
    this.focused = false;
  }

  appendChild(child) {
    this.children.push(child);
    this.firstChild = this.children[0] ?? null;
    return child;
  }

  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index !== -1) this.children.splice(index, 1);
    this.firstChild = this.children[0] ?? null;
    return child;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }

  dispatch(type, fields = {}) {
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...fields,
    };
    for (const listener of this.listeners.get(type) ?? []) listener(event);
    return event;
  }

  focus() {
    this.focused = true;
  }
}

function createFakeDom(html) {
  const dataMatch = /<script type="application\/json" id="help-search-index">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(dataMatch, 'search index data script exists');
  const elements = new Map();
  for (const id of [
    'help-search-index', 'help-search-form', 'help-search', 'help-search-status',
    'help-search-results', 'help-search-clear',
  ]) {
    elements.set(id, new FakeElement(id === 'help-search-index' ? 'script' : 'div'));
  }
  elements.get('help-search-index').textContent = dataMatch[1];
  elements.get('help-search-status').textContent = searchDataOf(html).ui.prompt;
  const document = {
    getElementById(id) {
      return elements.get(id) ?? null;
    },
    createElement(tagName) {
      return new FakeElement(tagName);
    },
  };
  // Compiles and runs the embedded local-only script against a tiny DOM shim.
  const factory = new Function('document', clientScriptOf(html));
  assert.equal(typeof factory, 'function');
  factory(document);
  return {
    byId: (id) => elements.get(id),
    input: elements.get('help-search'),
    form: elements.get('help-search-form'),
    status: elements.get('help-search-status'),
    results: elements.get('help-search-results'),
    clear: elements.get('help-search-clear'),
  };
}

function resultLinks(dom) {
  return dom.results.children.map((item) => item.children[0].getAttribute('href'));
}

// ---------------------------------------------------------------------------
// Manifest + verification
// ---------------------------------------------------------------------------

test('manifest lists generated file names and sha256, counts and validation', () => {
  const site = baseSite();
  assert.equal(site.schema, HELP_STATIC_SCHEMA);
  assert.equal(site.version, HELP_STATIC_VERSION);
  assert.deepEqual(site.locales, ['ar', 'en']);
  assert.deepEqual(site.files.map((file) => file.name).sort(), ['ar/index.html', 'en/index.html', 'manifest.json']);
  assert.equal(site.manifest.schema, HELP_STATIC_MANIFEST_SCHEMA);
  assert.equal(site.manifest.algorithm, 'sha256');
  assert.equal(site.manifest.source.version, SOURCE.version);
  assert.equal(site.manifest.source.sourceHash, baseBundle().generatedFrom.sourceHash);
  assert.equal(site.manifest.files.length, 2);
  assert.equal(site.manifest.files.some((entry) => entry.name === HELP_STATIC_MANIFEST_FILE), false,
    'the manifest does not list itself (the export envelope carries its descriptor)');

  for (const file of site.files) {
    assert.equal(file.sha256, sha256Hex(file.content), `${file.name} sha256 matches content`);
    assert.equal(file.bytes, Buffer.byteLength(file.content, 'utf8'), `${file.name} byte count matches content`);
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
  }
  for (const entry of site.manifest.files) {
    const file = fileOf(site, entry.name);
    assert.equal(entry.sha256, file.sha256);
    assert.equal(entry.bytes, file.bytes);
    assert.equal(entry.mediaType, file.mediaType);
    assert.equal(entry.sha256, sha256Hex(file.content));
  }
  const manifestFile = fileOf(site, HELP_STATIC_MANIFEST_FILE);
  assert.equal(manifestFile.mediaType, 'application/json; charset=utf-8');
  assert.equal(canonicalJson(JSON.parse(manifestFile.content)), canonicalJson(site.manifest));
  assert.equal(site.manifest.validation.schema, HELP_STATIC_VALIDATION_SCHEMA);
  assert.equal(site.manifest.validation.ok, true);
  assert.equal(site.manifest.validation.failures.length, 0);
  assert.ok(site.manifest.validation.warnings.length > 0, 'unreviewed source warnings stay visible');
  assert.equal(site.manifest.validation.summary.warnings, site.manifest.validation.warnings.length);
  assert.ok(site.manifest.validation.warnings.every((warning) => warning.code !== undefined));
  assert.equal(site.validation.schema, HELP_STATIC_VALIDATION_SCHEMA);
  assert.equal(site.validation.ok, true);
  assert.ok(Object.values(site.validation.checks).every(Boolean));
  assert.equal(site.validation.summary.files, 3);
  assert.equal(site.validation.summary.htmlFiles, 2);
  assert.equal(site.manifest.counts.pages, 2);
  assert.equal(site.manifest.counts.locales, 2);
  assert.equal(site.manifest.counts.errorCodes, baseBundle().errorCodes.length);
  assert.equal(site.manifest.helpCapability.noAction, true);
  assert.equal(site.manifest.helpCapability.network, false);
  assert.equal(verifyHelpStaticExport(site).ok, true);
  assert.equal(verifyHelpStaticExport(site).failures.length, 0);
});

test('tampered content, manifest entries and manifest file are detected', () => {
  const original = baseSite();

  // 1. Change a page without updating any hash.
  const contentTamper = structuredClone(original);
  const page = contentTamper.files.find((file) => file.name === 'en/index.html');
  page.content = page.content.replace('Help Center', 'Tampered Help Center');
  const first = verifyHelpStaticExport(contentTamper);
  assert.equal(first.ok, false);
  assert.ok(first.failures.some((failure) => failure.code === 'file-hash-mismatch' && failure.file === 'en/index.html'));
  assert.ok(first.failures.some((failure) => failure.code === 'file-size-mismatch'));
  assert.ok(first.failures.some((failure) => failure.code === 'manifest-entry-mismatch'));

  // 2. Recompute the page descriptor hash/bytes but leave the manifest stale.
  const descriptorTamper = structuredClone(original);
  const contentFile = descriptorTamper.files.find((file) => file.name === 'ar/index.html');
  contentFile.content = contentFile.content.replace('مركز المساعدة', 'مركز مساعدة معدل');
  contentFile.sha256 = sha256Hex(contentFile.content);
  contentFile.bytes = Buffer.byteLength(contentFile.content, 'utf8');
  const second = verifyHelpStaticExport(descriptorTamper);
  assert.equal(second.ok, false);
  assert.ok(second.failures.some((failure) => failure.code === 'manifest-entry-mismatch'));

  // 3. Change a manifest entry without changing manifest.json.
  const manifestObjectTamper = structuredClone(original);
  manifestObjectTamper.manifest.files[0].sha256 = '0'.repeat(64);
  const third = verifyHelpStaticExport(manifestObjectTamper);
  assert.equal(third.ok, false);
  assert.ok(third.failures.some((failure) => failure.code === 'manifest-file-mismatch'));

  // 4. Change manifest.json content without changing the in-memory manifest.
  const manifestFileTamper = structuredClone(original);
  const manifestFile = manifestFileTamper.files.find((file) => file.name === HELP_STATIC_MANIFEST_FILE);
  const parsed = JSON.parse(manifestFile.content);
  parsed.files[0].sha256 = 'f'.repeat(64);
  manifestFile.content = canonicalJson(parsed);
  manifestFile.sha256 = sha256Hex(manifestFile.content);
  manifestFile.bytes = Buffer.byteLength(manifestFile.content, 'utf8');
  const fourth = verifyHelpStaticExport(manifestFileTamper);
  assert.equal(fourth.ok, false);
  assert.ok(fourth.failures.some((failure) => failure.code === 'manifest-file-mismatch'));

  // 5. Drop a required page.
  const missingFileTamper = structuredClone(original);
  missingFileTamper.files = missingFileTamper.files.filter((file) => file.name !== 'en/index.html');
  const fifth = verifyHelpStaticExport(missingFileTamper);
  assert.equal(fifth.ok, false);
  assert.ok(fifth.failures.some((failure) => failure.code === 'missing-file'));

  // 6. Malformed inputs fail closed without throwing.
  assert.equal(verifyHelpStaticExport(null).ok, false);
  assert.equal(verifyHelpStaticExport({}).ok, false);
  assert.equal(verifyHelpStaticExport({ schema: HELP_STATIC_SCHEMA, version: HELP_STATIC_VERSION, files: [] }).ok, false);

  // Verification never mutates the good export.
  assert.equal(original.validation.ok, true);
  assert.equal(verifyHelpStaticExport(original).ok, true);
});

// ---------------------------------------------------------------------------
// Deterministic, valid standalone HTML
// ---------------------------------------------------------------------------

test('both locales render deterministic standalone HTML with semantic headings and landmarks', () => {
  const site = baseSite();
  const second = renderHelpStaticSite(SOURCE);
  assert.deepEqual(second.files, site.files, 'identical input yields identical file strings and hashes');
  assert.deepEqual(second.manifest, site.manifest);

  for (const locale of ['en', 'ar']) {
    const html = htmlOf(site, locale);
    const direction = locale === 'ar' ? 'rtl' : 'ltr';
    assert.ok(html.startsWith('<!doctype html>\n<html lang="' + locale + '" dir="' + direction + '">'));
    assert.match(html, /<meta charset="utf-8">/);
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
    assert.ok(html.endsWith('</html>\n'));
    assert.equal((html.match(/<h1\b/g) || []).length, 1, 'exactly one h1');
    assert.ok((html.match(/<h2\b/g) || []).length > 20, 'article and index h2 headings exist');
    assert.ok((html.match(/<h3\b/g) || []).length > 20, 'section and TOC h3 headings exist');
    assert.ok(html.indexOf('<h1') < html.indexOf('<h2'), 'h1 precedes h2');
    assert.match(html, /<main id="main" tabindex="-1" aria-label="[^"]+">/);
    assert.match(html, /<nav class="toc" id="toc" aria-label="[^"]+">/);
    assert.match(html, /<a class="skip-link" href="#main">/);
    assert.match(html, /<label for="help-search">/);
    assert.match(html, /<p id="help-search-status" class="search-status" role="status" aria-live="polite">/);
    assert.match(html, /<ol id="help-search-results" class="search-results" aria-label="[^"]+">/);
    assert.match(html, /<form id="help-search-form" class="search-form" role="search" aria-label="[^"]+">/);
    assert.ok(html.includes(':focus-visible'));
    assert.ok(html.includes('prefers-reduced-motion'));
    assert.ok(html.includes('prefers-color-scheme'));
    assert.ok(html.includes('.skip-link:focus'));
    const ids = [...html.matchAll(/\sid="([^"]*)"/g)].map((match) => match[1]);
    assert.equal(ids.length, new Set(ids).size, `${locale} ids are unique`);
    for (const href of hrefsOf(html)) {
      if (href.startsWith('#')) assert.ok(idsOf(html).has(href.slice(1)), `${locale} link ${href} resolves`);
    }
  }

  assert.equal(/<html[^>]*dir="rtl"/.test(htmlOf(site, 'en')), false,
    'the English page root is not RTL (the Arabic language-name link stays dir="rtl")');
  assert.ok(htmlOf(site, 'en').includes('href="../ar/index.html" hreflang="ar" lang="ar" dir="rtl"'));
  assert.ok(htmlOf(site, 'ar').includes('dir="rtl"'));
  assert.equal(htmlOf(site, 'ar').includes('lang="en" dir="ltr"'), true,
    'the Arabic page language nav identifies the English sibling as LTR');
  assert.equal(helpStaticDirection('ar'), 'rtl');
  assert.equal(helpStaticDirection('ar-EG'), 'rtl');
  assert.equal(helpStaticDirection('en-US'), 'ltr');
  assert.equal(helpStaticDirection('he'), 'rtl');
});

test('source and reordered source are identical output and the input is not mutated', () => {
  const before = JSON.stringify(SOURCE);
  const site = baseSite();
  assert.equal(JSON.stringify(SOURCE), before, 'renderHelpStaticSite does not mutate its source input');

  const reversed = structuredClone(SOURCE);
  reversed.articles.reverse();
  reversed.errorCodes.reverse();
  reversed.flags.reverse();
  reversed.locales.reverse();
  const reordered = renderHelpStaticSite(reversed);
  assert.deepEqual(reordered.files, site.files);
  assert.deepEqual(reordered.manifest, site.manifest);

  const pinned = renderHelpStaticSite(SOURCE, { generatedAt: '2026-12-23T00:00:00Z' });
  const pinnedAgain = renderHelpStaticSite(SOURCE, { generatedAt: '2026-12-23T00:00:00Z' });
  assert.deepEqual(pinned.files, pinnedAgain.files);
  assert.equal(pinned.manifest.generatedAt, '2026-12-23T00:00:00Z');
  assert.equal(htmlOf(pinned, 'en').includes('2026-12-23T00:00:00Z'), true);
  assert.equal(site.manifest.generatedAt, null);
  assert.equal(verifyHelpStaticExport(pinned).ok, true);

  const page = renderHelpStaticPage(SOURCE, 'ar');
  assert.equal(page.schema, HELP_STATIC_PAGE_SCHEMA);
  assert.equal(page.name, 'ar/index.html');
  assert.equal(page.direction, 'rtl');
  assert.equal(page.content, htmlOf(site, 'ar'));
  assert.equal(page.sha256, fileOf(site, 'ar/index.html').sha256);
  assert.equal(page.validation.ok, true);
});

// ---------------------------------------------------------------------------
// TOC, anchors and deep links
// ---------------------------------------------------------------------------

test('grouped table of contents covers every article exactly once with stable slug links', () => {
  const site = baseSite();
  const bundle = baseBundle();
  for (const locale of ['en', 'ar']) {
    const html = htmlOf(site, locale);
    const tocStart = html.indexOf('<nav class="toc"');
    const tocEnd = html.indexOf('</nav>', tocStart);
    assert.ok(tocStart !== -1 && tocEnd > tocStart);
    const toc = html.slice(tocStart, tocEnd);
    const groups = bundle.navigation.byLocale[locale];
    const articles = bundle.articles.byLocale[locale];
    assert.equal(articles.length, 30);

    for (const group of groups) {
      if (group.articles.length === 0) continue;
      assert.ok(toc.includes(`data-category="${group.id}"`), `${locale} TOC group ${group.id} is present`);
      assert.ok(toc.includes(escapeHtml(group.label)), `${locale} TOC group label is localized`);
      for (const item of group.articles) {
        assert.ok(toc.includes(`href="#${item.slug}"`), `${locale} TOC links ${item.slug}`);
        assert.ok(toc.includes(escapeHtml(item.title)), `${locale} TOC title is present`);
      }
    }
    for (const article of articles) {
      const occurrences = toc.split(`href="#${article.slug}"`).length - 1;
      assert.equal(occurrences, 1, `${locale} TOC links ${article.slug} exactly once`);
      assert.ok(html.includes(`<article class="help-article" id="${article.slug}"`));
      assert.ok(html.includes(`data-help-article="${article.id}"`));
      assert.ok(html.includes(`data-help-deep-link="${article.slug}"`));
    }
    const ids = idsOf(html);
    for (const article of articles) {
      for (const section of article.sections) {
        const deepLink = `${article.slug}#${section.id}`;
        assert.ok(ids.has(deepLink), `${locale} section anchor ${deepLink} exists`);
        assert.ok(html.includes(`href="#${deepLink}"`), `${locale} ${deepLink} is linked`);
        assert.ok(html.includes(`data-help-deep-link="${deepLink}"`));
        assert.ok(html.includes(`data-help-anchor="${section.id}"`));
      }
    }
  }
});

test('error-code index lists every code, localized summary and valid recovery deep link', () => {
  const site = baseSite();
  const bundle = baseBundle();
  assert.equal(bundle.errorCodes.length, 72);
  for (const locale of ['en', 'ar']) {
    const html = htmlOf(site, locale);
    const index = errorIndexOf(html);
    const ids = idsOf(html);
    for (const entry of bundle.errorCodes) {
      assert.ok(index.includes(`<code class="identifier" dir="ltr">${escapeHtml(entry.code)}</code>`), `${locale} ${entry.code}`);
      const summary = entry.summary[locale];
      assert.ok(summary && index.includes(escapeHtml(summary)), `${locale} summary for ${entry.code}`);
      assert.ok(index.includes(`href="#${entry.deepLink}"`), `${locale} deep link for ${entry.code}`);
      assert.ok(ids.has(entry.deepLink), `${locale} target for ${entry.code} exists`);
    }
    assert.equal(index.includes('What it means'), locale === 'en');
    assert.equal(index.includes('ما يعنيه'), locale === 'ar');
    assert.ok(index.includes('<h2 id="error-code-index-title">'));
    assert.ok(index.includes('<table class="index-table">'));
    assert.ok(index.includes('scope="row"'));
  }
});

test('capability index exposes localized labels, statuses and safe topic links', () => {
  const site = baseSite();
  const bundle = baseBundle();
  assert.equal(bundle.flags.length, 20);
  for (const locale of ['en', 'ar']) {
    const html = htmlOf(site, locale);
    const ids = idsOf(html);
    const start = html.indexOf('<section id="capability-index"');
    assert.notEqual(start, -1);
    const index = html.slice(start, html.indexOf('</section>', start));
    for (const flag of bundle.flags) {
      const label = flag.label[locale];
      assert.ok(index.includes(escapeHtml(label)), `${locale} flag label ${flag.id}`);
      assert.ok(index.includes(`href="#${flag.deepLink}"`), `${locale} flag link ${flag.id}`);
      assert.ok(ids.has(flag.deepLink));
    }
    assert.ok(index.includes(`<code class="identifier" dir="ltr">${escapeHtml(bundle.flags[0].id)}</code>`));
  }
});

// ---------------------------------------------------------------------------
// Local-only search
// ---------------------------------------------------------------------------

test('embedded search data is local, localized, complete and carries no product actions', () => {
  const site = baseSite();
  const bundle = baseBundle();
  for (const locale of ['en', 'ar']) {
    const html = htmlOf(site, locale);
    const data = searchDataOf(html);
    assert.equal(data.schema, HELP_STATIC_SEARCH_SCHEMA);
    assert.equal(data.locale, locale);
    assert.equal(data.capabilities.localOnly, true);
    assert.equal(data.capabilities.network, false);
    assert.equal(data.capabilities.readOnly, true);
    assert.equal(data.capabilities.noAction, true);
    const expected = bundle.articles.byLocale[locale];
    assert.equal(data.documents.length, expected.length);
    for (const doc of data.documents) {
      const original = expected.find((article) => article.id === doc.id);
      assert.ok(original, `${locale} search document ${doc.id} is an article`);
      assert.equal(doc.slug, original.slug);
      assert.equal(doc.title, original.title);
      assert.deepEqual(doc.headings, original.headings);
      assert.equal(doc.sections.length, original.sections.length);
      assert.equal(doc.sections[0].text, original.sections[0].text);
      assert.ok(Array.isArray(doc.aliases));
      assert.ok(Array.isArray(doc.errorCodes));
      assert.equal(Object.prototype.hasOwnProperty.call(doc, 'actions'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(doc, 'screens'), false);
    }
    const rawJson = /<script type="application\/json" id="help-search-index">([\s\S]*?)<\/script>/.exec(html)[1];
    assert.equal(rawJson.includes('<'), false, 'all < in JSON are \\u003c-escaped');
    assert.equal(rawJson.includes('</script'), false);
    assert.ok(data.ui.prompt);
    assert.ok(data.ui.noResults);
    assert.ok(data.ui.resultMany.includes('{count}'));
    assert.equal(data.ui.prompt, HELP_STATIC_UI_TEXT[locale].searchPrompt);
  }

  const script = clientScriptOf(htmlOf(site, 'en'));
  assert.ok(script.includes('addEventListener'));
  assert.ok(script.includes('preventDefault'));
  assert.ok(script.includes('textContent'));
  for (const forbidden of [
    /\bfetch\s*\(/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bEventSource\b/,
    /\bsendBeacon\b/, /\bimportScripts\b/, /\bwindow\.open\s*\(/, /\binnerHTML\b/,
    /\bouterHTML\b/, /\binsertAdjacentHTML\b/, /\bdocument\.write\s*\(/,
    /\beval\s*\(/, /\b(?:local|session)Storage\b/,
  ]) {
    assert.equal(forbidden.test(script), false, `client script avoids ${forbidden}`);
  }
  assert.equal(script.includes('</script'), false);
});

test('search box is a working local progressive enhancement (DOM shim, en + ar)', () => {
  const site = baseSite();

  const enHtml = htmlOf(site, 'en');
  const en = createFakeDom(enHtml);
  const enData = searchDataOf(enHtml);
  assert.equal(en.status.textContent, enData.ui.prompt, 'idle prompt is server-rendered');
  en.input.value = 'restore backup';
  en.input.dispatch('input');
  assert.ok(en.results.children.length >= 1);
  assert.match(en.status.textContent, /matching topic/);
  const enIds = idsOf(enHtml);
  for (const href of resultLinks(en)) {
    assert.ok(href.startsWith('#'));
    assert.ok(enIds.has(href.slice(1)), `search result target ${href} exists`);
  }
  assert.ok(en.results.children.some((item) => item.children[0].textContent.includes('Backup, verify and restore safely')));
  assert.equal(en.clear.hidden, false);

  en.input.value = 'zzzz-no-such-topic';
  en.input.dispatch('input');
  assert.equal(en.results.children.length, 0);
  assert.equal(en.status.textContent, enData.ui.noResults);

  en.input.value = 'queue';
  const submitEvent = en.form.dispatch('submit');
  assert.equal(submitEvent.defaultPrevented, true, 'submit is intercepted and never navigates');
  assert.ok(en.results.children.length >= 1);

  en.clear.dispatch('click');
  assert.equal(en.input.value, '');
  assert.equal(en.results.children.length, 0);
  assert.equal(en.status.textContent, enData.ui.prompt);
  assert.equal(en.input.focused, true);
  assert.equal(en.clear.hidden, true);

  en.input.value = 'queue';
  en.input.dispatch('input');
  en.input.dispatch('keydown', { key: 'Escape' });
  assert.equal(en.input.value, '');
  assert.equal(en.status.textContent, enData.ui.prompt);

  const arHtml = htmlOf(site, 'ar');
  const ar = createFakeDom(arHtml);
  const arData = searchDataOf(arHtml);
  ar.input.value = 'ازاي أوقف الوكيل؟';
  ar.input.dispatch('input');
  assert.ok(ar.results.children.length >= 1, 'Arabic benchmark query returns a local result');
  assert.equal(ar.clear.hidden, false);
  assert.notEqual(ar.status.textContent, arData.ui.noResults);
  const arIds = idsOf(arHtml);
  for (const href of resultLinks(ar)) {
    assert.ok(href.startsWith('#'));
    assert.ok(arIds.has(href.slice(1)), `Arabic search result target ${href} exists`);
  }
});

// ---------------------------------------------------------------------------
// Escaping / XSS / external references / action safety
// ---------------------------------------------------------------------------

test('escaping neutralizes markup and script injection in titles, headings, body, categories, flags and examples', () => {
  const source = structuredClone(SOURCE);
  const article = source.articles.find((entry) => entry.id === 'launch-close-quit');
  const payload = '<img src=x onerror=alert(1)> "quote" & <script>alert(2)</script>';
  article.locales.en.title = payload;
  article.locales.en.body[0].heading = '<svg onload=alert(3)>';
  article.locales.en.body[0].text = '</script><script>alert(4)</script> <a href="javascript:alert(5)" onclick="x">click</a>';
  article.locales.en.body[1].text = '<iframe src="x"></iframe> & <b>bold</b>';
  article.aliases.en.push('<img src=x onerror=alert(6)>');
  article.examples.push({
    id: 'synthetic-xss',
    locale: 'en',
    synthetic: true,
    text: '<script>alert(7)</script> "example"',
  });
  source.categories['getting-started'].en = '<b>Injected category</b>';
  source.flags[0].label.en = '<img src=x onerror=alert(8)>';
  source.errorCodes[0].summary.en = '<b>Injected summary</b>';
  source.reviewNote = '<script>alert(9)</script>';

  const site = renderHelpStaticSite(source);
  assert.equal(site.validation.ok, true);
  const html = htmlOf(site, 'en');

  assert.equal(html.includes('<img src=x'), false);
  assert.equal(html.includes('<svg onload'), false);
  assert.equal(html.includes('<iframe src="x">'), false);
  assert.equal(html.includes('<b>Injected'), false);
  assert.equal(html.includes('<script>alert(2)</script>'), false);
  assert.equal(html.includes('<script>alert(4)</script>'), false);
  assert.doesNotMatch(withoutAttributeValues(html), /<[a-z][^>]*\son[a-z][a-z0-9]*\s*=/i);
  assert.doesNotMatch(html, /\b(?:href|src|action)\s*=\s*["']?\s*javascript:/i);
  assert.equal(html.includes(escapeHtml(payload)), true);
  assert.equal(html.includes('&lt;svg onload=alert(3)&gt;'), true);
  assert.equal(html.includes('&lt;b&gt;bold&lt;/b&gt;'), true);
  assert.equal(html.includes(escapeHtml('<b>Injected summary</b>')), true);

  // The data block still contains the original strings as JSON data, never as
  // HTML: every `<` is escaped to \u003c so it cannot close the script element.
  const rawJson = /<script type="application\/json" id="help-search-index">([\s\S]*?)<\/script>/.exec(html)[1];
  assert.equal(rawJson.includes('<'), false);
  assert.equal(rawJson.includes('</script'), false);
  const data = JSON.parse(rawJson);
  const injectedDoc = data.documents.find((doc) => doc.id === 'launch-close-quit');
  assert.equal(injectedDoc.title, payload);
  assert.equal(injectedDoc.aliases.includes('<img src=x onerror=alert(6)>'), true);
  assert.equal((html.match(/<script\b/g) || []).length, 2, 'only the JSON data block and the fixed client script remain');
  assert.equal((html.match(/<\/script>/g) || []).length, 2);
  assert.equal(verifyHelpStaticExport(site).ok, true);

  assert.equal(escapeHtml('&<>"\''), '&amp;&lt;&gt;&quot;&#39;');
  assert.equal(escapeHtml(null), '');
});

test('no external references, remote scripts, inline handlers or action buttons exist in output', () => {
  const site = baseSite();
  for (const locale of ['en', 'ar']) {
    const html = htmlOf(site, locale);
    assert.doesNotMatch(html, /https?:\/\//i);
    assert.doesNotMatch(html, /\b(?:ftp|ws|wss|file):\/\//i);
    assert.doesNotMatch(html, /<link\b/i);
    assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=/i);
    assert.doesNotMatch(html, /<(?:iframe|object|embed|base)\b/i);
    assert.doesNotMatch(html, /@import/i);
    assert.doesNotMatch(html, /\burl\s*\(/i);
    assert.doesNotMatch(html, /\bsrc\s*=/i);
    assert.doesNotMatch(html, /<meta\b[^>]*http-equiv\s*=\s*["']?refresh/i);
    assert.doesNotMatch(withoutAttributeValues(html), /<[a-z][^>]*\son[a-z][a-z0-9]*\s*=/i);
    assert.doesNotMatch(withoutAttributeValues(html), /<[a-z][^>]*\sstyle\s*=/i);
    assert.doesNotMatch(html, /\bformaction\s*=/i);
    assert.doesNotMatch(html, /<form\b[^>]*\baction\s*=/i);
    assert.doesNotMatch(html, /role="button"/i);
    assert.equal((html.match(/<script\b/g) || []).length, 2);
    assert.equal((html.match(/<style\b/g) || []).length, 1);
    assert.equal((html.match(/<form\b/g) || []).length, 1);
    assert.ok(html.includes('<form id="help-search-form" class="search-form" role="search" aria-label="'));

    const withoutSearchForm = html.replace(/<form id="help-search-form"[\s\S]*?<\/form>/, '');
    assert.doesNotMatch(withoutSearchForm, /<button\b/i, 'every button belongs to the help search form');
    assert.doesNotMatch(withoutSearchForm, /<form\b/i);
    assert.doesNotMatch(withoutSearchForm, /<input\b/i);

    for (const href of hrefsOf(html)) {
      assert.ok(href.startsWith('#') || /^\.\.\/[a-z0-9-]+\/index\.html$/.test(href), `safe local href ${href}`);
    }

    assert.ok(html.includes('data-help-no-action="true"'));
    assert.ok(html.includes('data-help-semantics="read-only"'));
    assert.ok(html.includes('data-help-invokes-described-action="false"'));
  }
  assert.equal(HELP_STATIC_CAPABILITIES.readOnly, true);
  assert.equal(HELP_STATIC_CAPABILITIES.noAction, true);
  assert.equal(HELP_STATIC_CAPABILITIES.invokesDescribedAction, false);
  assert.equal(HELP_STATIC_CAPABILITIES.submitsPrompts, false);
  assert.equal(HELP_STATIC_CAPABILITIES.network, false);
  assert.equal(HELP_STATIC_CAPABILITIES.externalRequests, false);
  assert.equal(HELP_STATIC_CAPABILITIES.inlineEventHandlers, false);
  assert.equal(HELP_STATIC_CAPABILITIES.actionButtons, false);
  assert.equal(HELP_STATIC_CAPABILITIES.actionTaken, 'none');
});

test('external URLs in source text fail closed rather than becoming links', () => {
  const source = structuredClone(SOURCE);
  const article = source.articles.find((entry) => entry.id === 'launch-close-quit');
  article.locales.en.body[0].text += ' See https://example.invalid/help for more.';
  assert.throws(
    () => renderHelpStaticSite(source),
    (error) => {
      assert.ok(error instanceof HelpStaticRendererError);
      assert.equal(error.code, 'help-static/validation-failed');
      assert.ok(error.details.failures.some((failure) => failure.code === 'external-url'));
      return true;
    },
  );
  assert.throws(
    () => renderHelpStaticPage(source, 'en'),
    (error) => error instanceof HelpStaticRendererError && error.code === 'help-static/validation-failed',
  );
});

test('secrets and private absolute paths are rejected without echoing the value', () => {
  const secret = `ghp_${'A'.repeat(36)}`;
  const secretSource = structuredClone(SOURCE);
  secretSource.articles.find((entry) => entry.id === 'launch-close-quit').locales.en.body[0].text += ` ${secret}`;
  assert.throws(
    () => renderHelpStaticSite(secretSource),
    (error) => {
      assert.ok(error instanceof HelpStaticRendererError);
      assert.equal(error.code, 'help-static/invalid-bundle');
      const serialized = JSON.stringify(error.details) + error.message;
      assert.equal(serialized.includes(secret), false, 'the matched secret is never echoed');
      assert.equal(error.message.includes(secret), false);
      assert.ok(JSON.stringify(error.details.failures).includes('github-token'));
      return true;
    },
  );

  const localPath = '/Users/example-owner/secret-workspace/file.txt';
  const pathSource = structuredClone(SOURCE);
  pathSource.articles.find((entry) => entry.id === 'launch-close-quit').locales.en.body[0].text += ` ${localPath}`;
  assert.throws(
    () => renderHelpStaticSite(pathSource),
    (error) => {
      assert.ok(error instanceof HelpStaticRendererError);
      assert.equal(error.code, 'help-static/invalid-bundle');
      const serialized = JSON.stringify(error.details) + error.message;
      assert.equal(serialized.includes(localPath), false, 'the matched private path is never echoed');
      assert.equal(JSON.stringify(error.details.failures).includes('posix-user-home'), true);
      return true;
    },
  );

  for (const file of baseSite().files) {
    assert.equal(/https?:\/\//i.test(file.content), false);
    assert.equal(file.content.includes('/Users/'), false);
    assert.equal(file.content.includes('ghp_'), false);
  }
});

test('CSP is strict, has no unsafe sources and its SHA-256 hashes match the embedded style and script', () => {
  const site = baseSite();
  for (const locale of ['en', 'ar']) {
    const html = htmlOf(site, locale);
    const csp = cspOf(html);
    assert.ok(csp.includes("default-src 'none'"));
    assert.ok(csp.includes("connect-src 'none'"));
    assert.ok(csp.includes("base-uri 'none'"));
    assert.ok(csp.includes("form-action 'none'"));
    assert.ok(csp.includes("object-src 'none'"));
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|'self'|https?:|\*/i);
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)[1];
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
    assert.ok(csp.includes(`script-src 'sha256-${base64Sha256(script)}'`));
    assert.ok(csp.includes(`style-src 'sha256-${base64Sha256(style)}'`));
    assert.match(csp, /script-src 'sha256-[A-Za-z0-9+/=]+'/);
    assert.match(csp, /style-src 'sha256-[A-Za-z0-9+/=]+'/);

    // Changing only the script text makes the CSP hash check fail closed.
    const tampered = structuredClone(site);
    const file = tampered.files.find((entry) => entry.name === `${locale}/index.html`);
    file.content = file.content.replace('use strict', 'use strict ');
    const result = verifyHelpStaticExport(tampered);
    assert.equal(result.ok, false);
    assert.ok(result.failures.some((failure) => failure.code === 'csp-hash-mismatch'));
  }
  assert.equal(searchDataOf(htmlOf(site, 'en')).schema, HELP_STATIC_SEARCH_SCHEMA);
});

test('contextual (?) help entries are read-only links into real sections and never action buttons', () => {
  const site = baseSite();
  for (const locale of ['en', 'ar']) {
    const html = htmlOf(site, locale);
    const ids = idsOf(html);
    const links = [...html.matchAll(/<a\b[^>]*\bdata-help-id="([^"]*)"[^>]*>/g)];
    assert.equal(links.length, SOURCE.interactiveEntries.length);
    assert.equal(links.length, 101);
    for (const match of links) {
      const tag = match[0];
      assert.ok(tag.includes('data-help-readonly="true"'));
      assert.ok(tag.includes('data-help-no-action="true"'));
      const href = /\bhref="([^"]*)"/.exec(tag);
      assert.ok(href && href[1].startsWith('#'));
      assert.ok(ids.has(href[1].slice(1)), `${locale} contextual link ${href[1]} resolves`);
    }
    const section = html.slice(html.indexOf('<section id="contextual-help-index"'));
    assert.ok(section.includes('data-help-semantics="read-only"'));
    assert.ok(section.includes('data-help-no-action="true"'));
    assert.equal(section.includes('<button'), false);
    assert.equal(section.includes(' onclick'), false);
    assert.ok(html.includes(HELP_STATIC_UI_TEXT[locale].contextualTitle));
    assert.ok(html.includes(HELP_STATIC_UI_TEXT[locale].semantics));
  }
  const ctx = htmlOf(site, 'en').slice(htmlOf(site, 'en').indexOf('<section id="contextual-help-index"'));
  assert.ok(ctx.includes('data-help-id="confirm.permission-mode"'));
  assert.ok(ctx.includes('Help: Permission mode'));
});

test('synthetic examples from the source render localized and source extras are optional for bundles', () => {
  const sourceSite = baseSite();
  for (const locale of ['en', 'ar']) {
    const html = htmlOf(sourceSite, locale);
    const expectedCount = SOURCE.articles.filter((article) =>
      (article.examples ?? []).some((example) => example.synthetic === true && example.locale === locale && example.text))
      .length;
    const occurrences = html.split(`<strong>${escapeHtml(HELP_STATIC_UI_TEXT[locale].exampleLabel)}</strong>`).length - 1;
    assert.equal(occurrences, expectedCount);
    assert.ok(html.includes('data-example-id="ex-launch-close-quit-en"') === (locale === 'en'));
  }

  const bundle = baseBundle();
  const bundleOnly = renderHelpStaticSite(bundle);
  assert.equal(bundleOnly.validation.ok, true);
  assert.equal(homeContextual(bundleOnly), false);
  assert.equal(htmlOf(bundleOnly, 'en').includes('Synthetic example'), false);
  assert.ok(htmlOf(bundleOnly, 'en').includes('data-help-no-action="true"'));
  assert.ok(htmlOf(bundleOnly, 'en').includes('Error-code index'));

  // Supplying the matching source restores source-only extras, with equal output.
  const enriched = renderHelpStaticSite(bundle, { source: SOURCE });
  assert.deepEqual(enriched.files, sourceSite.files);
  assert.deepEqual(enriched.manifest, sourceSite.manifest);

  const changed = structuredClone(SOURCE);
  changed.articles[0].locales.en.body[0].text += ' changed';
  assert.throws(
    () => renderHelpStaticSite(bundle, { source: changed }),
    (error) => error instanceof HelpStaticRendererError && error.code === 'help-static/source-mismatch',
  );
});

function homeContextual(site) {
  return site.files.some((file) => file.name.endsWith('.html') && file.content.includes('id="contextual-help-index"'));
}

test('locales option limiting keeps a valid standalone export', () => {
  const site = renderHelpStaticSite(SOURCE, { locales: ['en'] });
  assert.deepEqual(site.locales, ['en']);
  assert.deepEqual(site.manifest.locales, ['en']);
  assert.deepEqual(site.files.map((file) => file.name).sort(), ['en/index.html', 'manifest.json']);
  const html = htmlOf(site, 'en');
  assert.equal(html.includes('../ar/index.html'), false);
  assert.equal(html.includes('class="locale-nav"'), false);
  assert.equal(verifyHelpStaticExport(site).ok, true);
  assert.throws(
    () => renderHelpStaticSite(SOURCE, { locales: ['fr'] }),
    (error) => error instanceof HelpStaticRendererError && error.code === 'help-static/unknown-locale',
  );
  assert.throws(
    () => renderHelpStaticPage(SOURCE, 'fr'),
    (error) => error instanceof HelpStaticRendererError && error.code === 'help-static/unknown-locale',
  );
});

test('the renderer module is pure: no filesystem, network, clock, randomness or environment reads', () => {
  for (const forbidden of [
    /['"]node:fs['"]/, /['"]fs['"]/, /\breadFileSync\b/, /\bwriteFileSync\b/,
    /\bfetch\s*\(/, /\bXMLHttpRequest\b/, /\bWebSocket\b/,
    /\bDate\.now\b/, /\bnew\s+Date\b/, /\bperformance\.now\b/, /\bMath\.random\b/,
    /\bprocess\.env\b/, /\bsetTimeout\b/, /\bsetInterval\b/,
  ]) {
    assert.equal(forbidden.test(MODULE_TEXT), false, `module avoids ${forbidden}`);
  }
  assert.ok(MODULE_TEXT.includes("from 'node:crypto'"));
  assert.ok(MODULE_TEXT.includes("from './helpBundle.js'"));
  assert.ok(MODULE_TEXT.includes("from './helpUiController.js'"));
  assert.equal(HELP_STATIC_UI_TEXT.en.searchLabel, 'Search help');
  assert.equal(HELP_STATIC_UI_TEXT.ar.searchLabel, 'ابحث في المساعدة');
  assert.ok(Object.isFrozen(HELP_STATIC_CAPABILITIES));
  assert.ok(Object.isFrozen(HELP_STATIC_UI_TEXT.ar));
});
