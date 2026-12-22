// V10 H01/H08 — pure deterministic offline documentation bundle builder.
//
// Scope: pure, deterministic, offline. No fs, no network, no clock, no random
// values and no environment reads. The caller injects the versioned help source
// (docs/help/shall-help.v1.json) and optional asset content; this module turns
// them into one canonical, exportable, self-describing bundle and validates it.
//
// The bundle is locale-keyed (articles.byLocale[locale] / navigation.byLocale),
// carries a serializable search-index payload, error-code and flag indexes,
// an assets manifest with per-asset content hashes, coverage and review status,
// and locale-independent stable deep links (`slug#anchor`).
//
// Integrity is not authenticity: the hashes detect accidental or naive tampering
// of an exported bundle. A signer must be added outside this pure module for
// adversarial provenance. Review status is derived from the source and is never
// self-certified here: validation reports unreviewed critical instructions as
// warnings and, with `requireReviewed: true`, as failures.
//
// Public surface:
//   HELP_BUNDLE_SCHEMA / HELP_BUNDLE_VERSION / HELP_BUNDLE_MANIFEST_SCHEMA
//   HELP_BUNDLE_SEARCH_SCHEMA / HELP_BUNDLE_VALIDATION_SCHEMA
//   HELP_BUNDLE_HASH_SECTIONS / HELP_BUNDLE_SECRET_PATTERNS
//   HelpBundleError
//   canonicalJson(value) / sha256Hex(value)
//   helpSourceHash(source)
//   buildHelpBundle(source, options)
//   validateHelpBundle(bundle, options)
//   computeHelpBundleExportDigest(bundle)
//   getHelpBundleArticle(bundle, ref, locale)
//   resolveHelpBundleLink(bundle, link, locale)

import { createHash } from 'node:crypto';
import { buildHelpIndex, checkHelpCoverage } from './helpCenter.js';

export const HELP_BUNDLE_SCHEMA = 'shall.help.bundle.v1';
export const HELP_BUNDLE_VERSION = '1.0.0';
export const HELP_BUNDLE_MANIFEST_SCHEMA = 'shall.help.bundle.manifest.v1';
export const HELP_BUNDLE_SEARCH_SCHEMA = 'shall.help.bundle.search.v1';
export const HELP_BUNDLE_VALIDATION_SCHEMA = 'shall.help.bundle.validation.v1';

// Top-level sections covered by manifest.hashes, in canonical order.
export const HELP_BUNDLE_HASH_SECTIONS = Object.freeze([
  'locale',
  'articles',
  'navigation',
  'searchIndex',
  'errorCodes',
  'flags',
  'assets',
  'coverage',
  'review',
]);

// Named secret detectors. Findings never echo the matched value.
export const HELP_BUNDLE_SECRET_PATTERNS = Object.freeze([
  { id: 'private-key-block', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { id: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { id: 'openai-style-key', re: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { id: 'stripe-live-key', re: /\bsk_live_[0-9A-Za-z]{16,}\b/ },
  { id: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/ },
  { id: 'bearer-token', re: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/ },
  {
    id: 'credential-assignment',
    re: /(?:api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?key|password|passwd)\s*[:=]\s*["'][^"'\s]{8,}["']/i,
  },
]);

// Named private absolute path detectors. Relative help API paths such as
// `/api/v1/prompts` are intentionally not matched.
export const HELP_BUNDLE_PRIVATE_PATH_PATTERNS = Object.freeze([
  { id: 'posix-user-home', re: /(^|[^A-Za-z0-9_.:-])\/(?:Users|home|root)\// },
  { id: 'macos-private', re: /(^|[^A-Za-z0-9_.:-])\/private\// },
  { id: 'macos-temp', re: /(^|[^A-Za-z0-9_.:-])\/var\/folders\// },
  { id: 'windows-user-home', re: /\b[A-Za-z]:\\{1,2}(?:Users|Documents and Settings)\\/i },
  { id: 'file-uri', re: /\bfile:\/\//i },
  { id: 'tilde-home', re: /(^|[\s("'`])(?:~|\$HOME)\// },
  { id: 'unc-share', re: /(^|[\s("'`])\\\\[A-Za-z0-9_.-]+\\/ },
]);

const DEFAULT_HEADING_FALLBACK = 'section';
const TEXT_ENCODER = new TextEncoder();
const HASH_HEX = /^[0-9a-f]{64}$/;

export class HelpBundleError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'HelpBundleError';
    this.code = code;
    this.details = details;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asString = (value) => (typeof value === 'string' ? value : value == null ? '' : String(value));
const textBytes = (value) => TEXT_ENCODER.encode(value).length;

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeStringArray(value) {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === 'string' && entry.length > 0) : [];
}

function uniqueSorted(values) {
  return [...new Set(values)].sort(compareStrings);
}

function asStringArray(value) {
  return [...normalizeStringArray(value)];
}

function sortedObjectKeys(value) {
  const result = {};
  for (const key of Object.keys(value).sort(compareStrings)) result[key] = value[key];
  return result;
}

// ---------------------------------------------------------------------------
// Canonical JSON + SHA-256
// ---------------------------------------------------------------------------

/**
 * Deterministic JSON text: object keys sorted lexicographically (UTF-16 code
 * units), array order preserved, no insignificant whitespace, `undefined`
 * object properties omitted and `undefined` array items encoded as null.
 * Only JSON-compatible data is accepted; non-finite numbers and non-plain
 * objects throw rather than silently changing meaning.
 */
export function canonicalJson(value) {
  return canonicalValue(value, new Set());
}

function canonicalValue(value, stack) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string') return JSON.stringify(value);
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type === 'number') {
    if (!Number.isFinite(value)) {
      throw new HelpBundleError('help-bundle/invalid-json-number', 'canonical JSON supports only finite numbers');
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (type === 'undefined') return 'null';
  if (type !== 'object') {
    throw new HelpBundleError('help-bundle/invalid-json-value', `canonical JSON cannot encode ${type}`);
  }
  if (stack.has(value)) {
    throw new HelpBundleError('help-bundle/invalid-json-value', 'canonical JSON cannot encode a circular structure');
  }
  stack.add(value);
  try {
    if (Array.isArray(value)) {
      const items = [];
      for (const item of value) {
        const itemType = typeof item;
        items.push(itemType === 'undefined' || itemType === 'function' || itemType === 'symbol' ? 'null' : canonicalValue(item, stack));
      }
      return `[${items.join(',')}]`;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new HelpBundleError('help-bundle/invalid-json-value', 'canonical JSON accepts only plain objects and arrays');
    }
    const keys = Object.keys(value).sort(compareStrings);
    const parts = [];
    for (const key of keys) {
      const item = value[key];
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue;
      parts.push(`${JSON.stringify(key)}:${canonicalValue(item, stack)}`);
    }
    return `{${parts.join(',')}}`;
  } finally {
    stack.delete(value);
  }
}

/** Lowercase SHA-256 hex of a UTF-8 string. Deterministic and offline. */
export function sha256Hex(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

/**
 * Digest of the whole export except `manifest.exportDigest` itself. Covers the
 * schema/version, generatedFrom, generatedAt, locale metadata, all content
 * sections and the manifest hashes. Changing locale metadata intentionally
 * changes this digest; changing input article order does not (the builder
 * canonicalizes order before hashing).
 */
export function computeHelpBundleExportDigest(bundle) {
  if (!isRecord(bundle)) {
    throw new HelpBundleError('help-bundle/invalid-bundle', 'bundle must be an object');
  }
  const { manifest, ...rest } = bundle;
  if (isRecord(manifest)) {
    const { exportDigest: _ignored, ...manifestWithoutDigest } = manifest;
    return sha256Hex(canonicalJson({ ...rest, manifest: manifestWithoutDigest }));
  }
  return sha256Hex(canonicalJson(rest));
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

function localizedLabel(entry, locale, fallbackLocale) {
  if (typeof entry === 'string') return entry;
  if (!isRecord(entry)) return '';
  for (const code of [locale, fallbackLocale, 'en']) {
    if (typeof entry?.[code] === 'string' && entry[code]) return entry[code];
  }
  return '';
}

function buildDeepLinks(slug, anchors) {
  const sections = {};
  for (const anchor of anchors) {
    sections[anchor] = anchor ? `${slug}#${anchor}` : slug;
  }
  return { self: slug, sections };
}

function normalizeSections(content) {
  const body = Array.isArray(content?.body) ? content.body : [];
  return body
    .filter((section) => isRecord(section))
    .map((section, index) => ({
      id: typeof section.id === 'string' && section.id ? section.id : `section-${index + 1}`,
      heading: asString(section.heading),
      text: asString(section.text),
    }));
}

function sortedArticlesOf(source) {
  return Array.isArray(source.articles)
    ? source.articles
        .filter(isRecord)
        .slice()
        .sort((a, b) => compareStrings(asString(a.id), asString(b.id)) || compareStrings(asString(a.slug), asString(b.slug)))
    : [];
}

// Canonical source ordering shared by the builder and the source hash. It
// covers the order-insensitive top-level collections only; article/section
// text and array order inside a section are never reduced.
function normalizeSourceOrder(source) {
  const rawLocales = normalizeStringArray(source.locales);
  const rawRequired = normalizeStringArray(source.requiredLocales);
  const errorCodes = (Array.isArray(source.errorCodes) ? source.errorCodes : [])
    .filter(isRecord)
    .slice()
    .sort((a, b) => compareStrings(asString(a.code), asString(b.code)));
  const flags = (Array.isArray(source.flags) ? source.flags : [])
    .filter(isRecord)
    .slice()
    .sort((a, b) => compareStrings(asString(a.id), asString(b.id)));
  return {
    ...source,
    locales: uniqueSorted(rawLocales),
    requiredLocales: uniqueSorted(rawRequired.length ? rawRequired : rawLocales),
    articles: sortedArticlesOf(source),
    errorCodes,
    flags,
  };
}

/**
 * Canonical source content hash. Equal for sources that differ only in the
 * order of articles, locales/requiredLocales, error codes or flags, so the
 * bundle digest is stable when a source is reordered.
 */
export function helpSourceHash(source) {
  if (!isRecord(source)) {
    throw new HelpBundleError('help-bundle/invalid-source', 'help source must be an object');
  }
  return sha256Hex(canonicalJson(normalizeSourceOrder(source)));
}

function normalizeArticleEntries(source, sortedArticles, locales, defaultLocale, fallbackLocale) {
  const categories = isRecord(source.categories) ? source.categories : {};
  const byLocale = {};
  for (const locale of locales) byLocale[locale] = [];
  for (const article of sortedArticles) {
    if (!isRecord(article) || typeof article.id !== 'string' || !article.id) continue;
    const id = article.id;
    const slug = typeof article.slug === 'string' && article.slug ? article.slug : id;
    const anchors = asStringArray(article.anchors);
    const articleCodes = asStringArray(article.errorCodes);
    const articleScreens = asStringArray(article.screens);
    const articleActions = asStringArray(article.actions);
    const articleAssets = asStringArray(article.assets);
    const labels = asStringArray(article.labels);
    for (const locale of locales) {
      const content = isRecord(article.locales) && isRecord(article.locales[locale]) ? article.locales[locale] : null;
      if (!content) continue;
      const title = asString(content.title).trim();
      const sections = normalizeSections(content);
      if (!title || sections.length === 0) continue;
      const headings = Array.isArray(content.headings) && content.headings.length
        ? content.headings.map(asString)
        : sections.map((section) => section.heading);
      const aliases = Array.isArray(article.aliases?.[locale])
        ? article.aliases[locale].filter((entry) => typeof entry === 'string')
        : [];
      const category = typeof article.category === 'string' && article.category ? article.category : 'uncategorized';
      byLocale[locale].push({
        id,
        slug,
        locale,
        category,
        categoryLabel: localizedLabel(categories[category], locale, fallbackLocale),
        criticalSafety: article.criticalSafety === true,
        labels,
        errorCodes: articleCodes,
        screens: articleScreens,
        actions: articleActions,
        assets: articleAssets,
        anchors,
        version: article.version ?? null,
        updatedAt: article.updatedAt ?? null,
        sourceStatus: article.sourceStatus ?? null,
        verifiedAt: article.verifiedAt ?? null,
        verifiedBaseline: article.verifiedBaseline ?? null,
        title,
        headings,
        sections,
        aliases,
        deepLinks: buildDeepLinks(slug, anchors),
        translationFallback: { used: false, requestedLocale: locale, resultLocale: locale, reason: null },
      });
    }
  }
  // Sorting here makes the output independent of caller article order. Within
  // a locale articles are ordered by id (stable deep links do not depend on it).
  for (const locale of locales) {
    byLocale[locale].sort((a, b) => compareStrings(a.id, b.id) || compareStrings(a.slug, b.slug));
  }
  return byLocale;
}

function buildNavigation(source, byLocale, locales, defaultLocale, fallbackLocale) {
  const categories = isRecord(source.categories) ? source.categories : {};
  const navByLocale = {};
  for (const locale of locales) {
    const entries = byLocale[locale] ?? [];
    const grouped = new Map();
    for (const entry of entries) {
      const key = entry.category;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(entry);
    }
    const categoryIds = uniqueSorted([...Object.keys(categories), ...grouped.keys()]);
    navByLocale[locale] = categoryIds.map((id) => ({
      id,
      label: localizedLabel(categories[id], locale, fallbackLocale) || id,
      articles: (grouped.get(id) ?? [])
        .slice()
        .sort((a, b) => compareStrings(a.id, b.id))
        .map((entry) => ({
          id: entry.id,
          slug: entry.slug,
          title: entry.title,
          criticalSafety: entry.criticalSafety,
          deepLink: entry.slug,
        })),
    }));
  }
  return { byLocale: navByLocale, orderedBy: 'category-id-then-article-id-locale-independent' };
}

function mapToSortedObject(map) {
  const result = {};
  for (const key of [...map.keys()].sort(compareStrings)) result[key] = map.get(key);
  return result;
}

function buildSearchIndex(source, sortedArticles, locales, requiredLocales, defaultLocale, fallbackLocale) {
  const indexSource = {
    ...source,
    locales,
    requiredLocales,
    articles: sortedArticles,
  };
  const index = buildHelpIndex(indexSource);
  const documents = index.docs.map((doc) => {
    const fields = {};
    const fieldSets = {};
    for (const field of Object.keys(doc.fields)) {
      fields[field] = [...doc.fields[field].sequence];
      fieldSets[field] = [...doc.fields[field].set].sort(compareStrings);
    }
    const pairs = {};
    for (const field of Object.keys(doc.pairs)) pairs[field] = [...doc.pairs[field]].sort(compareStrings);
    const terms = {};
    for (const [term, counts] of doc.terms.entries()) terms[term] = { ...counts };
    return {
      articleId: doc.articleId,
      slug: doc.slug,
      locale: doc.locale,
      order: doc.order,
      category: doc.category,
      criticalSafety: doc.criticalSafety,
      labels: [...doc.labels],
      title: doc.title,
      headings: [...doc.headings],
      anchors: [...doc.anchors],
      sections: doc.sections.map((section) => ({ id: section.id, heading: section.heading, text: section.text })),
      aliases: [...doc.aliases],
      codes: [...doc.codes].sort(compareStrings),
      titleNorm: doc.titleNorm,
      aliasesNorm: doc.aliasesNorm,
      headingsNorm: doc.headingsNorm,
      bodyNorm: doc.bodyNorm,
      fields,
      fieldSets,
      pairs,
      terms,
    };
  });
  const vocab = {};
  const docCounts = {};
  for (const locale of locales) {
    vocab[locale] = mapToSortedObject(index.vocab[locale] ?? new Map());
    docCounts[locale] = index.docCounts[locale] ?? 0;
  }
  const stopWords = [...index.stopWords].sort(compareStrings);
  const synonyms = index.synonyms
    .map((group) => [...new Set(group)].sort(compareStrings))
    .filter((group) => group.length > 1)
    .sort((a, b) => compareStrings(a.join(' '), b.join(' ')));
  return {
    schema: HELP_BUNDLE_SEARCH_SCHEMA,
    sourceVersion: source.version ?? null,
    locales: [...locales],
    requiredLocales: [...requiredLocales],
    defaultLocale,
    fallbackLocale,
    stopWords,
    synonyms,
    documents,
    vocab,
    docCounts,
  };
}

function indexCounts(documents, locales) {
  const counts = {};
  for (const locale of locales) counts[locale] = documents.filter((doc) => doc.locale === locale).length;
  return counts;
}

function buildErrorCodes(source, sortedArticles) {
  const byId = new Map();
  for (const article of sortedArticles) {
    if (isRecord(article) && typeof article.id === 'string') byId.set(article.id, article);
  }
  return (Array.isArray(source.errorCodes) ? source.errorCodes : [])
    .filter((entry) => isRecord(entry) && typeof entry.code === 'string' && entry.code)
    .map((entry) => {
      const article = byId.get(entry.articleId);
      const slug = typeof article?.slug === 'string' && article.slug ? article.slug : (article?.id ?? null);
      const anchor = typeof entry.anchor === 'string' && entry.anchor ? entry.anchor : null;
      const deepLink = slug ? (anchor ? `${slug}#${anchor}` : slug) : null;
      return {
        code: entry.code,
        articleId: entry.articleId ?? null,
        anchor,
        deepLink,
        summary: isRecord(entry.summary) ? entry.summary : {},
      };
    })
    .sort((a, b) => compareStrings(a.code, b.code));
}

function buildFlags(source, sortedArticles) {
  const byId = new Map();
  for (const article of sortedArticles) {
    if (isRecord(article) && typeof article.id === 'string') byId.set(article.id, article);
  }
  return (Array.isArray(source.flags) ? source.flags : [])
    .filter((flag) => isRecord(flag) && typeof flag.id === 'string' && flag.id)
    .map((flag) => {
      const article = byId.get(flag.articleId);
      const slug = typeof article?.slug === 'string' && article.slug ? article.slug : (article?.id ?? null);
      const anchor = typeof flag.anchor === 'string' && flag.anchor ? flag.anchor : null;
      const deepLink = slug ? (anchor ? `${slug}#${anchor}` : slug) : null;
      return { ...flag, anchor, deepLink };
    })
    .sort((a, b) => compareStrings(a.id, b.id));
}

function isSafeRelativeAssetPath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > 512) return false;
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  if (path.startsWith('/') || path.startsWith('\\') || path.startsWith('~')) return false;
  if (/^[A-Za-z]:/.test(path)) return false;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path)) return false;
  if (path.includes('\\')) return false;
  const segments = path.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return false;
  return true;
}

function normalizeAssets(assetInputs) {
  if (assetInputs === undefined || assetInputs === null) return { manifest: [], content: {} };
  if (!Array.isArray(assetInputs)) {
    throw new HelpBundleError('help-bundle/invalid-assets', 'options.assets must be an array of asset definition objects');
  }
  const manifest = [];
  const content = {};
  const seen = new Set();
  for (const asset of assetInputs) {
    if (!isRecord(asset)) {
      throw new HelpBundleError('help-bundle/invalid-assets', 'each asset definition must be an object');
    }
    if (typeof asset.id !== 'string' || !asset.id) {
      throw new HelpBundleError('help-bundle/invalid-assets', 'each asset definition needs a non-empty string id');
    }
    if (seen.has(asset.id)) {
      throw new HelpBundleError('help-bundle/duplicate-asset', `duplicate asset id ${asset.id}`, { assetId: asset.id });
    }
    if (typeof asset.content !== 'string') {
      throw new HelpBundleError('help-bundle/missing-asset-content', `asset ${asset.id} needs string content`, { assetId: asset.id });
    }
    seen.add(asset.id);
    const body = asset.content;
    content[asset.id] = body;
    const entry = {
      id: asset.id,
      path: typeof asset.path === 'string' && asset.path ? asset.path : `assets/${asset.id}`,
      articleId: asset.articleId ?? null,
      anchor: asset.anchor ?? null,
      mediaType: typeof asset.mediaType === 'string' && asset.mediaType ? asset.mediaType : 'application/octet-stream',
      bytes: textBytes(body),
      sha256: sha256Hex(body),
      alt: isRecord(asset.alt) ? asset.alt : {},
    };
    if (asset.status !== undefined) entry.status = asset.status;
    manifest.push(entry);
  }
  manifest.sort((a, b) => compareStrings(a.id, b.id));
  const sortedContent = {};
  for (const id of Object.keys(content).sort(compareStrings)) sortedContent[id] = content[id];
  return { manifest, content: sortedContent };
}

function buildReview(source, coverage, byLocale, defaultLocale) {
  const criticalEntries = (byLocale[defaultLocale] ?? []).filter((entry) => entry.criticalSafety === true);
  const criticalIds = new Set(criticalEntries.map((entry) => entry.id));
  const unreviewed = new Set();
  const stale = new Set();
  for (const failure of Array.isArray(coverage.failures) ? coverage.failures : []) {
    if (!isRecord(failure) || !criticalIds.has(failure.articleId)) continue;
    if (failure.code === 'missing-critical-verification') unreviewed.add(failure.articleId);
    if (failure.code === 'stale-critical-instruction') stale.add(failure.articleId);
  }
  const unreviewedIds = [...unreviewed].sort(compareStrings);
  const staleIds = [...stale].sort(compareStrings);
  const unresolved = new Set([...unreviewedIds, ...staleIds]);
  const benchmark = isRecord(source.benchmark) ? source.benchmark : {};
  const queue = isRecord(source.reviewQueue) ? source.reviewQueue : null;
  const blockers = [];
  if (source.reviewed !== true) blockers.push({ code: 'source-unreviewed' });
  for (const articleId of unreviewedIds) blockers.push({ code: 'critical-unreviewed', articleId });
  for (const articleId of staleIds) blockers.push({ code: 'critical-stale', articleId });
  if (benchmark.reviewed !== true) blockers.push({ code: 'benchmark-unreviewed' });
  const qualifies = blockers.length === 0;
  return {
    reviewed: source.reviewed === true,
    sourceStatus: source.sourceStatus ?? null,
    reviewNote: source.reviewNote ?? null,
    reviewedBy: source.reviewedBy ?? null,
    reviewedAt: source.reviewedAt ?? null,
    evaluatedAt: coverage.asOf ?? source.evaluatedAt ?? null,
    selfCertified: false,
    qualifies,
    status: qualifies ? 'reviewed' : 'unreviewed',
    policy: isRecord(source.policy)
      ? {
          behaviorBaseline: source.policy.behaviorBaseline ?? null,
          staleCriticalAfterDays: source.policy.staleCriticalAfterDays ?? null,
        }
      : {},
    critical: {
      total: criticalEntries.length,
      verified: criticalEntries.length - unresolved.size,
      unreviewed: unreviewedIds,
      stale: staleIds,
    },
    benchmark: {
      reviewed: benchmark.reviewed === true,
      reviewedBy: benchmark.reviewedBy ?? null,
      reviewedAt: benchmark.reviewedAt ?? null,
      status: benchmark.status ?? null,
    },
    reviewQueue: queue
      ? {
          status: queue.status ?? null,
          submittedAt: queue.submittedAt ?? null,
          reviewed: queue.reviewed === true,
          submittedArticles: asStringArray(queue.submittedArticles),
          submittedCriticalArticles: asStringArray(queue.submittedCriticalArticles),
        }
      : null,
    blockers,
  };
}

/**
 * Build one deterministic exportable offline help bundle from the versioned
 * help source. Pure: the caller supplies already-loaded JSON and optional asset
 * definitions. `options.generatedAt` is a caller-pinned string (never a clock);
 * `options.now` is an optional caller-pinned evaluation time for coverage only.
 *
 * @param {object} source shall.help.source.v1 object
 * @param {{assets?: Array<object>, generatedAt?: string, now?: string}} [options]
 */
export function buildHelpBundle(source, options = {}) {
  if (!isRecord(source) || !Array.isArray(source.articles)) {
    throw new HelpBundleError('help-bundle/invalid-source', 'help source must be an object with an articles array');
  }
  if (options !== null && typeof options !== 'object') {
    throw new HelpBundleError('help-bundle/invalid-options', 'options must be an object');
  }
  const config = isRecord(options) ? options : {};
  // Sorting source articles here (not mutating source) makes output stable
  // under reordering of the versioned source array.
  const normalizedSource = normalizeSourceOrder(source);
  const locales = normalizedSource.locales;
  const requiredLocales = normalizedSource.requiredLocales;
  const defaultLocale = typeof source.defaultLocale === 'string' && source.defaultLocale
    ? source.defaultLocale
    : (locales[0] ?? null);
  const fallbackLocale = typeof source.fallbackLocale === 'string' && source.fallbackLocale
    ? source.fallbackLocale
    : defaultLocale;
  const sortedArticles = normalizedSource.articles;

  const byLocale = normalizeArticleEntries(normalizedSource, sortedArticles, locales, defaultLocale, fallbackLocale);
  const navigation = buildNavigation(normalizedSource, byLocale, locales, defaultLocale, fallbackLocale);
  const searchIndex = buildSearchIndex(normalizedSource, sortedArticles, locales, requiredLocales, defaultLocale, fallbackLocale);
  const errorCodes = buildErrorCodes(normalizedSource, sortedArticles);
  const flags = buildFlags(normalizedSource, sortedArticles);
  const assets = normalizeAssets(config.assets);
  const coverage = checkHelpCoverage(normalizedSource, typeof config.now === 'string' ? { now: config.now } : {});
  const review = buildReview(normalizedSource, coverage, byLocale, defaultLocale);
  const localesMetadata = {
    defaultLocale,
    fallbackLocale,
    locales: [...locales],
    requiredLocales: [...requiredLocales],
    localeNames: isRecord(source.localeNames) ? sortedObjectKeys(source.localeNames) : {},
    uiText: isRecord(source.uiText) ? sortedObjectKeys(source.uiText) : {},
    statusLabels: isRecord(source.statusLabels) ? sortedObjectKeys(source.statusLabels) : {},
    categories: isRecord(source.categories) ? sortedObjectKeys(source.categories) : {},
  };

  const sourceHash = helpSourceHash(source);
  const generatedFrom = {
    schema: source.schema ?? null,
    version: source.version ?? null,
    sourceHash,
    sourceStatus: source.sourceStatus ?? null,
    updatedAt: source.updatedAt ?? null,
    evaluatedAt: source.evaluatedAt ?? null,
    behaviorBaseline: isRecord(source.policy) ? source.policy.behaviorBaseline ?? null : null,
  };

  const sections = { locale: localesMetadata, articles: { byLocale }, navigation, searchIndex, errorCodes, flags, assets, coverage, review };
  const hashes = {};
  for (const section of HELP_BUNDLE_HASH_SECTIONS) {
    hashes[section] = sha256Hex(canonicalJson(sections[section]));
  }

  const bundle = {
    schema: HELP_BUNDLE_SCHEMA,
    version: HELP_BUNDLE_VERSION,
    generatedFrom,
    generatedAt: typeof config.generatedAt === 'string' ? config.generatedAt : null,
    ...sections,
    manifest: {
      schema: HELP_BUNDLE_MANIFEST_SCHEMA,
      algorithm: 'sha256',
      hashes,
      sourceHash,
      contentStats: {
        articlesPerLocale: indexCounts(searchIndex.documents, locales),
        locales: locales.length,
        errorCodes: errorCodes.length,
        flags: flags.length,
        assets: assets.manifest.length,
      },
    },
  };
  bundle.manifest.exportDigest = computeHelpBundleExportDigest(bundle);
  return bundle;
}

// ---------------------------------------------------------------------------
// Reading / deep links
// ---------------------------------------------------------------------------

function findBundleEntry(bundle, ref) {
  if (!isRecord(bundle) || !isRecord(bundle.articles) || !isRecord(bundle.articles.byLocale)) return null;
  const key = typeof ref === 'string' ? ref : asString(ref?.id ?? ref?.slug ?? '');
  if (!key) return null;
  const byLocale = bundle.articles.byLocale;
  for (const locale of Object.keys(byLocale)) {
    const list = Array.isArray(byLocale[locale]) ? byLocale[locale] : [];
    for (const entry of list) {
      if (isRecord(entry) && (entry.id === key || entry.slug === key)) return entry;
    }
  }
  return null;
}

/**
 * Resolve a localized article entry. Unknown article -> null. Missing requested
 * locale falls back explicitly through `translationFallback` (requested ->
 * result; reason `unsupported-locale` or `missing-translation`), matching the
 * helpCenter core's contract.
 */
export function getHelpBundleArticle(bundle, ref, locale = undefined) {
  const found = findBundleEntry(bundle, ref);
  if (!found) return null;
  const meta = isRecord(bundle.locale) ? bundle.locale : {};
  const locales = normalizeStringArray(meta.locales);
  const requestedLocale = typeof locale === 'string' && locale ? locale : (meta.defaultLocale ?? locales[0] ?? null);
  let resolvedLocale = requestedLocale;
  let fallback = { used: false, requestedLocale, resultLocale: requestedLocale, reason: null };
  if (!locales.includes(requestedLocale)) {
    resolvedLocale = locales.includes(meta.fallbackLocale) ? meta.fallbackLocale : (locales.includes(meta.defaultLocale) ? meta.defaultLocale : (locales[0] ?? null));
    fallback = { used: true, requestedLocale, resultLocale: resolvedLocale, reason: 'unsupported-locale' };
  }
  const byLocale = isRecord(bundle.articles) && isRecord(bundle.articles.byLocale) ? bundle.articles.byLocale : {};
  let list = Array.isArray(byLocale[resolvedLocale]) ? byLocale[resolvedLocale] : [];
  let entry = list.find((candidate) => isRecord(candidate) && (candidate.id === found.id || candidate.slug === found.slug));
  if (!entry) {
    const candidates = [meta.fallbackLocale, meta.defaultLocale, ...locales].filter(
      (candidate) => typeof candidate === 'string' && candidate && candidate !== resolvedLocale,
    );
    for (const candidate of candidates) {
      const candidateList = Array.isArray(byLocale[candidate]) ? byLocale[candidate] : [];
      const match = candidateList.find((row) => isRecord(row) && (row.id === found.id || row.slug === found.slug));
      if (match) {
        entry = match;
        resolvedLocale = candidate;
        fallback = { used: true, requestedLocale, resultLocale: candidate, reason: 'missing-translation' };
        break;
      }
    }
  }
  if (!entry) return null;
  return { ...entry, requestedLocale, locale: resolvedLocale, translationFallback: fallback };
}

/**
 * Resolve a stable locale-independent deep link (`slug` or `slug#anchor`).
 * Returns null for an unknown article/anchor. The anchor comes from the article
 * content, so locale fallback keeps the same link.
 */
export function resolveHelpBundleLink(bundle, link, locale = undefined) {
  const raw = asString(link).trim();
  if (!raw) return null;
  const hashIndex = raw.indexOf('#');
  const slugPart = hashIndex === -1 ? raw : raw.slice(0, hashIndex);
  const anchor = hashIndex === -1 ? null : raw.slice(hashIndex + 1);
  const article = getHelpBundleArticle(bundle, slugPart, locale);
  if (!article) return null;
  const anchors = Array.isArray(article.anchors) ? article.anchors : [];
  if (anchor !== null && !anchors.includes(anchor)) return null;
  const section = anchor ? (Array.isArray(article.sections) ? article.sections.find((entry) => entry.id === anchor) : null) : null;
  if (anchor !== null && !section) return null;
  return {
    articleId: article.id,
    slug: article.slug,
    anchor,
    locale: article.locale,
    requestedLocale: article.requestedLocale,
    translationFallback: article.translationFallback,
    title: article.title,
    section: section ? { id: section.id, heading: section.heading } : null,
    deepLink: anchor ? `${article.slug}#${anchor}` : article.slug,
  };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function pushFailure(failures, code, details = {}) {
  failures.push({ code, ...details });
}

function sameStringArray(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function isHexDigest(value) {
  return typeof value === 'string' && HASH_HEX.test(value);
}

function scanString(value, path, failures) {
  for (const pattern of HELP_BUNDLE_PRIVATE_PATH_PATTERNS) {
    pattern.re.lastIndex = 0;
    if (pattern.re.test(value)) {
      pushFailure(failures, 'unsafe-private-path', { pattern: pattern.id, path });
    }
  }
  for (const pattern of HELP_BUNDLE_SECRET_PATTERNS) {
    pattern.re.lastIndex = 0;
    if (pattern.re.test(value)) {
      pushFailure(failures, 'secret-pattern', { pattern: pattern.id, path });
    }
  }
}

function scanBundleStrings(value, path, failures, seen) {
  if (typeof value === 'string') {
    scanString(value, path, failures);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      scanBundleStrings(value[index], `${path}[${index}]`, failures, seen);
    }
    return;
  }
  for (const key of Object.keys(value)) {
    scanBundleStrings(value[key], `${path}.${key}`, failures, seen);
  }
}

function parseIsoMs(value) {
  if (typeof value !== 'string' || !value) return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

/**
 * Validate an exported bundle. `ok` means structural integrity: schema/version,
 * manifest hashes vs content, deterministic export digest, declared locales and
 * per-locale article coverage, anchors and deep links, navigation, search-index
 * payload, error codes/flags references, assets manifest/content hashes, safe
 * asset paths and no private paths/secrets. Coverage and review are reported
 * honestly and do not make `ok` false by default; `requireCoverage: true` and
 * `requireReviewed: true` promote their gaps to structural failures.
 *
 * Optional expectations: `{ source, expectedSourceVersion, expectedSourceHash,
 * expectedExportDigest }`. Passing the current `source` detects both a version
 * change (`source-version-mismatch`) and same-version content drift
 * (`source-hash-drift`).
 */
export function validateHelpBundle(bundle, options = {}) {
  const config = isRecord(options) ? options : {};
  const failures = [];
  const warnings = [];
  if (!isRecord(bundle)) {
    pushFailure(failures, 'invalid-bundle', { message: 'bundle must be an object' });
    return validationResult(bundle, failures, warnings);
  }
  if (bundle.schema !== HELP_BUNDLE_SCHEMA) {
    pushFailure(failures, 'unsupported-schema', { expected: HELP_BUNDLE_SCHEMA, actual: bundle.schema ?? null });
  }
  if (bundle.version !== HELP_BUNDLE_VERSION) {
    pushFailure(failures, 'unsupported-version', { expected: HELP_BUNDLE_VERSION, actual: bundle.version ?? null });
  }

  // --- manifest hashes + export digest ------------------------------------
  const manifest = bundle.manifest;
  if (!isRecord(manifest)) {
    pushFailure(failures, 'missing-manifest');
  } else {
    if (manifest.schema !== HELP_BUNDLE_MANIFEST_SCHEMA) {
      pushFailure(failures, 'invalid-manifest', { field: 'schema', actual: manifest.schema ?? null });
    }
    if (manifest.algorithm !== 'sha256') {
      pushFailure(failures, 'unsupported-hash-algorithm', { actual: manifest.algorithm ?? null });
    }
    const hashes = manifest.hashes;
    if (!isRecord(hashes)) {
      pushFailure(failures, 'invalid-manifest', { field: 'hashes' });
    } else {
      for (const section of HELP_BUNDLE_HASH_SECTIONS) {
        if (!isHexDigest(hashes[section])) {
          pushFailure(failures, 'missing-manifest-hash', { section });
          continue;
        }
        let actual;
        try {
          actual = sha256Hex(canonicalJson(bundle[section] === undefined ? null : bundle[section]));
        } catch (error) {
          pushFailure(failures, 'invalid-bundle-content', { section, message: asString(error?.message) });
          continue;
        }
        if (actual !== hashes[section]) {
          pushFailure(failures, 'manifest-hash-mismatch', { section, expected: hashes[section], actual });
        }
      }
    }
    if (!isHexDigest(manifest.exportDigest)) {
      pushFailure(failures, 'missing-export-digest');
    } else {
      let actualDigest = null;
      try {
        actualDigest = computeHelpBundleExportDigest(bundle);
      } catch (error) {
        pushFailure(failures, 'invalid-bundle-content', { section: 'bundle', message: asString(error?.message) });
      }
      if (actualDigest !== null && actualDigest !== manifest.exportDigest) {
        pushFailure(failures, 'export-digest-mismatch', { expected: manifest.exportDigest, actual: actualDigest });
      }
    }
    if (typeof manifest.sourceHash !== 'string' || !isHexDigest(manifest.sourceHash)) {
      pushFailure(failures, 'invalid-manifest', { field: 'sourceHash' });
    }
  }

  const generatedFrom = isRecord(bundle.generatedFrom) ? bundle.generatedFrom : null;
  if (!generatedFrom) {
    pushFailure(failures, 'missing-generated-from');
  } else {
    if (typeof generatedFrom.sourceHash !== 'string' || !isHexDigest(generatedFrom.sourceHash)) {
      pushFailure(failures, 'invalid-generated-from', { field: 'sourceHash' });
    } else if (isRecord(manifest) && manifest.sourceHash !== generatedFrom.sourceHash) {
      pushFailure(failures, 'source-hash-manifest-mismatch', {
        expected: generatedFrom.sourceHash,
        actual: manifest.sourceHash ?? null,
      });
    }
    if (typeof generatedFrom.version !== 'string' || !generatedFrom.version) {
      pushFailure(failures, 'invalid-generated-from', { field: 'version' });
    }
  }

  // --- locale metadata -----------------------------------------------------
  const localeMeta = bundle.locale;
  const locales = isRecord(localeMeta) ? uniqueSorted(normalizeStringArray(localeMeta.locales)) : [];
  const requiredLocales = isRecord(localeMeta) ? uniqueSorted(normalizeStringArray(localeMeta.requiredLocales)) : [];
  const defaultLocale = isRecord(localeMeta) && typeof localeMeta.defaultLocale === 'string' ? localeMeta.defaultLocale : (locales[0] ?? null);
  if (!isRecord(localeMeta)) {
    pushFailure(failures, 'missing-locale');
  } else {
    if (locales.length === 0) pushFailure(failures, 'missing-locale');
    for (const locale of requiredLocales) {
      if (!locales.includes(locale)) pushFailure(failures, 'missing-locale', { locale, required: true });
    }
    if (requiredLocales.length === 0) pushFailure(failures, 'invalid-locale', { field: 'requiredLocales' });
    if (defaultLocale && !locales.includes(defaultLocale)) {
      pushFailure(failures, 'invalid-locale', { field: 'defaultLocale', locale: defaultLocale });
    }
    const fallbackLocale = typeof localeMeta.fallbackLocale === 'string' ? localeMeta.fallbackLocale : null;
    if (fallbackLocale && !locales.includes(fallbackLocale)) {
      pushFailure(failures, 'invalid-locale', { field: 'fallbackLocale', locale: fallbackLocale });
    }
  }

  const articlesRoot = bundle.articles;
  const byLocale = isRecord(articlesRoot) && isRecord(articlesRoot.byLocale) ? articlesRoot.byLocale : null;
  if (!byLocale) {
    pushFailure(failures, 'missing-articles');
  }

  // --- articles per locale ------------------------------------------------
  const perLocale = new Map();
  const slugOwners = new Map();
  const slugById = new Map();
  const anchorsById = new Map();
  for (const locale of locales) perLocale.set(locale, new Map());
  if (byLocale) {
    for (const locale of Object.keys(byLocale)) {
      if (!locales.includes(locale)) {
        pushFailure(failures, 'undeclared-locale', { locale });
      }
    }
  }
  for (const locale of locales) {
    const list = byLocale && Array.isArray(byLocale[locale]) ? byLocale[locale] : null;
    if (!list) {
      pushFailure(failures, 'missing-locale-content', { locale });
      continue;
    }
    const map = perLocale.get(locale);
    for (const entry of list) {
      if (!isRecord(entry)) {
        pushFailure(failures, 'invalid-article', { locale });
        continue;
      }
      if (typeof entry.id !== 'string' || !entry.id) {
        pushFailure(failures, 'invalid-article', { locale, field: 'id' });
        continue;
      }
      const articleId = entry.id;
      if (map.has(articleId)) {
        pushFailure(failures, 'duplicate-article', { locale, articleId });
        continue;
      }
      map.set(articleId, entry);
      if (entry.locale !== locale) {
        pushFailure(failures, 'article-locale-mismatch', { articleId, locale, actual: entry.locale ?? null });
      }
      if (typeof entry.slug !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(entry.slug)) {
        pushFailure(failures, 'invalid-slug', { articleId, locale, slug: entry.slug ?? null });
      }
      const slug = typeof entry.slug === 'string' && entry.slug ? entry.slug : articleId;
      const owner = slugOwners.get(slug);
      if (owner && owner !== articleId) {
        pushFailure(failures, 'duplicate-slug', { articleId, locale, slug, otherArticleId: owner });
      } else {
        slugOwners.set(slug, articleId);
      }
      const knownSlug = slugById.get(articleId);
      if (knownSlug && knownSlug !== slug) {
        pushFailure(failures, 'slug-locale-mismatch', { articleId, locale, slug, otherSlug: knownSlug });
      } else if (!knownSlug) {
        slugById.set(articleId, slug);
      }
      if (typeof entry.title !== 'string' || !entry.title.trim()) {
        pushFailure(failures, 'invalid-article', { articleId, locale, field: 'title' });
      }
      const sections = Array.isArray(entry.sections) ? entry.sections : null;
      if (!sections || sections.length === 0) {
        pushFailure(failures, 'invalid-article', { articleId, locale, field: 'sections' });
      }
      const sectionIds = [];
      if (sections) {
        for (const section of sections) {
          if (!isRecord(section) || typeof section.id !== 'string' || !section.id) {
            pushFailure(failures, 'invalid-article', { articleId, locale, field: 'section.id' });
            continue;
          }
          sectionIds.push(section.id);
        }
      }
      const anchors = asStringArray(entry.anchors);
      if (anchors.length === 0) {
        pushFailure(failures, 'missing-anchor', { articleId, locale, anchor: null });
      }
      const sectionSet = new Set(sectionIds);
      const anchorSet = new Set(anchors);
      for (const anchor of anchors) {
        if (!sectionSet.has(anchor)) pushFailure(failures, 'missing-anchor', { articleId, locale, anchor });
      }
      for (const id of sectionIds) {
        if (!anchorSet.has(id)) pushFailure(failures, 'unexpected-anchor', { articleId, locale, anchor: id });
      }
      if (anchors.length === sectionIds.length && new Set(anchors).size === anchors.length
        && anchors.every((anchor, index) => anchor === sectionIds[index]) === false
        && anchorSet.size === sectionSet.size
        && [...anchorSet].every((anchor) => sectionSet.has(anchor))) {
        pushFailure(failures, 'anchor-order-mismatch', { articleId, locale });
      }
      if (anchors.length !== new Set(anchors).size) {
        pushFailure(failures, 'duplicate-anchor', { articleId, locale });
      }
      if (Array.isArray(entry.headings) && entry.headings.length !== anchors.length) {
        pushFailure(failures, 'heading-count-mismatch', { articleId, locale });
      }
      const priorAnchors = anchorsById.get(articleId);
      if (priorAnchors && !sameStringArray(priorAnchors, anchors)) {
        pushFailure(failures, 'anchor-locale-mismatch', { articleId, locale });
      } else if (!priorAnchors) {
        anchorsById.set(articleId, anchors);
      }
      const deepLinks = entry.deepLinks;
      if (!isRecord(deepLinks) || deepLinks.self !== slug) {
        pushFailure(failures, 'broken-deep-link', { articleId, locale, expected: slug, actual: deepLinks?.self ?? null });
      }
      if (!isRecord(deepLinks) || !isRecord(deepLinks.sections)) {
        pushFailure(failures, 'broken-deep-link', { articleId, locale, anchor: null, reason: 'missing-deep-link-map' });
      } else {
        for (const anchor of anchors) {
          const expected = anchor ? `${slug}#${anchor}` : slug;
          if (deepLinks.sections[anchor] !== expected) {
            pushFailure(failures, 'broken-deep-link', { articleId, locale, anchor, expected, actual: deepLinks.sections[anchor] ?? null });
          }
        }
      }
    }
  }

  const allArticleIds = new Set();
  for (const map of perLocale.values()) for (const id of map.keys()) allArticleIds.add(id);
  for (const locale of requiredLocales) {
    const map = perLocale.get(locale);
    if (!map) continue;
    for (const articleId of allArticleIds) {
      if (!map.has(articleId)) pushFailure(failures, 'missing-article-locale', { articleId, locale });
    }
  }
  for (const locale of locales) {
    const map = perLocale.get(locale);
    if (!map) continue;
    for (const articleId of map.keys()) {
      if (defaultLocale && !perLocale.get(defaultLocale)?.has(articleId)) {
        pushFailure(failures, 'missing-article', { articleId, locale: defaultLocale, referencedBy: locale });
      }
    }
  }

  const defaultMap = defaultLocale ? perLocale.get(defaultLocale) : undefined;
  const anyMap = defaultMap ?? perLocale.get(locales[0] ?? '') ?? new Map();

  // --- navigation ---------------------------------------------------------
  const navigation = bundle.navigation;
  const navByLocale = isRecord(navigation) && isRecord(navigation.byLocale) ? navigation.byLocale : null;
  if (!navByLocale) {
    pushFailure(failures, 'missing-navigation');
  } else {
    for (const locale of locales) {
      const groups = Array.isArray(navByLocale[locale]) ? navByLocale[locale] : null;
      if (!groups) {
        pushFailure(failures, 'missing-navigation', { locale });
        continue;
      }
      const seen = new Set();
      for (const group of groups) {
        if (!isRecord(group) || typeof group.id !== 'string' || !group.id || !Array.isArray(group.articles)) {
          pushFailure(failures, 'invalid-navigation', { locale });
          continue;
        }
        for (const item of group.articles) {
          if (!isRecord(item) || typeof item.id !== 'string' || !item.id) {
            pushFailure(failures, 'invalid-navigation', { locale, groupId: group.id });
            continue;
          }
          if (seen.has(item.id)) {
            pushFailure(failures, 'duplicate-navigation-entry', { locale, articleId: item.id });
            continue;
          }
          seen.add(item.id);
          const entry = perLocale.get(locale)?.get(item.id);
          if (!entry) {
            pushFailure(failures, 'missing-article', { articleId: item.id, locale, referencedBy: 'navigation' });
            continue;
          }
          if (item.deepLink !== entry.slug) {
            pushFailure(failures, 'broken-deep-link', { articleId: item.id, locale, expected: entry.slug, actual: item.deepLink ?? null });
          }
          if (group.id !== entry.category) {
            pushFailure(failures, 'navigation-category-mismatch', { articleId: item.id, locale, groupId: group.id, category: entry.category });
          }
        }
      }
      for (const articleId of perLocale.get(locale)?.keys() ?? []) {
        if (!seen.has(articleId)) pushFailure(failures, 'missing-navigation-entry', { articleId, locale });
      }
    }
  }

  // --- search index payload ----------------------------------------------
  const searchIndex = bundle.searchIndex;
  if (!isRecord(searchIndex) || !Array.isArray(searchIndex.documents)) {
    pushFailure(failures, 'missing-search-index');
  } else {
    const docsByLocale = new Map();
    for (const doc of searchIndex.documents) {
      if (!isRecord(doc) || typeof doc.articleId !== 'string' || typeof doc.locale !== 'string') {
        pushFailure(failures, 'invalid-search-document');
        continue;
      }
      if (!docsByLocale.has(doc.locale)) docsByLocale.set(doc.locale, new Map());
      const localeDocs = docsByLocale.get(doc.locale);
      if (localeDocs.has(doc.articleId)) {
        pushFailure(failures, 'duplicate-search-document', { locale: doc.locale, articleId: doc.articleId });
        continue;
      }
      localeDocs.set(doc.articleId, doc);
      const entry = perLocale.get(doc.locale)?.get(doc.articleId);
      if (!entry) {
        pushFailure(failures, 'missing-article', { articleId: doc.articleId, locale: doc.locale, referencedBy: 'searchIndex' });
        continue;
      }
      const docAnchors = asStringArray(doc.anchors);
      if (!sameStringArray(docAnchors, asStringArray(entry.anchors))) {
        pushFailure(failures, 'anchor-mismatch', { articleId: doc.articleId, locale: doc.locale, expected: entry.anchors ?? [], actual: docAnchors });
      }
      if (doc.slug !== entry.slug) {
        pushFailure(failures, 'search-document-mismatch', { articleId: doc.articleId, locale: doc.locale, field: 'slug' });
      }
    }
    for (const locale of locales) {
      const docs = docsByLocale.get(locale) ?? new Map();
      for (const articleId of perLocale.get(locale)?.keys() ?? []) {
        if (!docs.has(articleId)) pushFailure(failures, 'missing-search-document', { articleId, locale });
      }
    }
  }

  // --- error codes + flags -------------------------------------------------
  const knownArticle = (articleId) => {
    if (typeof articleId !== 'string') return null;
    return anyMap.get(articleId) ?? null;
  };
  if (!Array.isArray(bundle.errorCodes)) {
    pushFailure(failures, 'missing-error-codes');
  } else {
    const seenCodes = new Set();
    for (const code of bundle.errorCodes) {
      if (!isRecord(code) || typeof code.code !== 'string' || !code.code) {
        pushFailure(failures, 'invalid-error-code');
        continue;
      }
      if (seenCodes.has(code.code)) pushFailure(failures, 'duplicate-error-code', { errorCode: code.code });
      seenCodes.add(code.code);
      const entry = knownArticle(code.articleId);
      if (!entry) {
        pushFailure(failures, 'missing-article', { errorCode: code.code, articleId: code.articleId ?? null, referencedBy: 'errorCode' });
        continue;
      }
      const anchor = code.anchor ?? null;
      if (anchor !== null && !asStringArray(entry.anchors).includes(anchor)) {
        pushFailure(failures, 'missing-anchor', { errorCode: code.code, articleId: code.articleId, anchor });
      }
      const expected = anchor ? `${entry.slug}#${anchor}` : entry.slug;
      if (code.deepLink !== expected) {
        pushFailure(failures, 'broken-deep-link', { errorCode: code.code, expected, actual: code.deepLink ?? null });
      }
      for (const locale of requiredLocales) {
        if (typeof code.summary?.[locale] !== 'string' || !code.summary[locale].trim()) {
          pushFailure(failures, 'missing-error-code-locale', { errorCode: code.code, locale });
        }
      }
    }
  }
  if (!Array.isArray(bundle.flags)) {
    pushFailure(failures, 'missing-flags');
  } else {
    const seenFlags = new Set();
    for (const flag of bundle.flags) {
      if (!isRecord(flag) || typeof flag.id !== 'string' || !flag.id) {
        pushFailure(failures, 'invalid-flag');
        continue;
      }
      if (seenFlags.has(flag.id)) pushFailure(failures, 'duplicate-flag', { flagId: flag.id });
      seenFlags.add(flag.id);
      let entry = null;
      if (flag.articleId !== null && flag.articleId !== undefined) {
        entry = knownArticle(flag.articleId);
        if (!entry) {
          pushFailure(failures, 'missing-article', { flagId: flag.id, articleId: flag.articleId, referencedBy: 'flag' });
        } else {
          if (flag.anchor !== null && flag.anchor !== undefined && !asStringArray(entry.anchors).includes(flag.anchor)) {
            pushFailure(failures, 'missing-anchor', { flagId: flag.id, articleId: flag.articleId, anchor: flag.anchor });
          }
          const expected = flag.anchor ? `${entry.slug}#${flag.anchor}` : entry.slug;
          if (flag.deepLink !== expected) {
            pushFailure(failures, 'broken-deep-link', { flagId: flag.id, expected, actual: flag.deepLink ?? null });
          }
        }
      } else if (flag.deepLink !== null && flag.deepLink !== undefined && typeof flag.deepLink !== 'string') {
        pushFailure(failures, 'invalid-flag', { flagId: flag.id, field: 'deepLink' });
      }
      for (const locale of requiredLocales) {
        if (typeof flag.label?.[locale] !== 'string' || !flag.label[locale].trim()) {
          pushFailure(failures, 'missing-flag-locale', { flagId: flag.id, locale });
        }
      }
    }
  }

  // --- assets manifest -----------------------------------------------------
  const assets = bundle.assets;
  if (!isRecord(assets) || !Array.isArray(assets.manifest) || !isRecord(assets.content)) {
    pushFailure(failures, 'missing-assets');
  } else {
    const manifestIds = new Set();
    for (const asset of assets.manifest) {
      if (!isRecord(asset) || typeof asset.id !== 'string' || !asset.id) {
        pushFailure(failures, 'invalid-asset');
        continue;
      }
      if (manifestIds.has(asset.id)) pushFailure(failures, 'duplicate-asset', { assetId: asset.id });
      manifestIds.add(asset.id);
      if (!isSafeRelativeAssetPath(asset.path)) {
        pushFailure(failures, 'unsafe-asset-path', { assetId: asset.id, path: asset.path ?? null });
      }
      const content = assets.content[asset.id];
      if (typeof content !== 'string') {
        pushFailure(failures, 'missing-asset', { assetId: asset.id, kind: 'content' });
      } else {
        if (asset.bytes !== textBytes(content)) {
          pushFailure(failures, 'asset-size-mismatch', { assetId: asset.id, expected: asset.bytes ?? null, actual: textBytes(content) });
        }
        if (asset.sha256 !== sha256Hex(content)) {
          pushFailure(failures, 'asset-hash-mismatch', { assetId: asset.id, expected: asset.sha256 ?? null, actual: sha256Hex(content) });
        }
      }
      if (asset.articleId !== null && asset.articleId !== undefined) {
        const entry = knownArticle(asset.articleId);
        if (!entry) {
          pushFailure(failures, 'missing-article', { assetId: asset.id, articleId: asset.articleId, referencedBy: 'asset' });
        } else if (asset.anchor !== null && asset.anchor !== undefined && !asStringArray(entry.anchors).includes(asset.anchor)) {
          pushFailure(failures, 'missing-anchor', { assetId: asset.id, articleId: asset.articleId, anchor: asset.anchor });
        }
      }
      for (const locale of requiredLocales) {
        if (typeof asset.alt?.[locale] !== 'string' || !asset.alt[locale].trim()) {
          pushFailure(failures, 'missing-asset-alt', { assetId: asset.id, locale });
        }
      }
    }
    for (const key of Object.keys(assets.content)) {
      if (!manifestIds.has(key)) pushFailure(failures, 'unexpected-asset', { assetId: key });
    }
    for (const map of perLocale.values()) {
      for (const entry of map.values()) {
        for (const assetId of asStringArray(entry.assets)) {
          if (!manifestIds.has(assetId)) {
            pushFailure(failures, 'missing-asset', { articleId: entry.id, locale: entry.locale, assetId });
          }
        }
      }
    }
  }

  // --- privacy / secrets scan over every string in the export -------------
  scanBundleStrings(bundle, '$', failures, new Set());

  // --- review honesty ------------------------------------------------------
  const review = bundle.review;
  if (!isRecord(review)) {
    pushFailure(failures, 'missing-review');
  } else {
    const criticalEntries = [...anyMap.values()].filter((entry) => entry.criticalSafety === true);
    const criticalIds = new Set(criticalEntries.map((entry) => entry.id));
    const behaviorBaseline = generatedFrom?.behaviorBaseline ?? review.policy?.behaviorBaseline ?? null;
    const staleDays = review.policy?.staleCriticalAfterDays === null || review.policy?.staleCriticalAfterDays === undefined
      ? 120
      : Number.isFinite(Number(review.policy.staleCriticalAfterDays))
        ? Number(review.policy.staleCriticalAfterDays)
        : 120;
    const evaluatedAtMs = parseIsoMs(review.evaluatedAt ?? generatedFrom?.evaluatedAt);
    const unreviewed = new Set();
    const stale = new Set();
    for (const entry of criticalEntries) {
      const verifiedMs = parseIsoMs(entry.verifiedAt);
      if (!Number.isFinite(verifiedMs)) {
        unreviewed.add(entry.id);
      } else if (behaviorBaseline && entry.verifiedBaseline !== behaviorBaseline) {
        stale.add(entry.id);
      } else if (Number.isFinite(evaluatedAtMs) && Math.floor((evaluatedAtMs - verifiedMs) / 86_400_000) > staleDays) {
        stale.add(entry.id);
      }
    }
    const reportedUnreviewed = asStringArray(review.critical?.unreviewed).filter((id) => criticalIds.has(id));
    const reportedStale = asStringArray(review.critical?.stale).filter((id) => criticalIds.has(id));
    if (review.critical && (review.critical.total !== criticalEntries.length
      || !sameStringArray(reportedUnreviewed.slice().sort(compareStrings), [...unreviewed].sort(compareStrings))
      || !sameStringArray(reportedStale.slice().sort(compareStrings), [...stale].sort(compareStrings)))) {
      pushFailure(failures, 'review-status-inconsistent', { field: 'critical' });
    }
    if (review.selfCertified === true) {
      pushFailure(failures, 'self-certified-review', { reason: 'selfCertified-flag' });
    }
    const claimsReviewed = review.reviewed === true;
    if (claimsReviewed && unreviewed.size > 0) {
      pushFailure(failures, 'self-certified-review', { reason: 'unreviewed-critical-articles', articleIds: [...unreviewed].sort(compareStrings) });
    }
    if (claimsReviewed && typeof review.sourceStatus === 'string' && /unreviewed/i.test(review.sourceStatus)) {
      pushFailure(failures, 'self-certified-review', { reason: 'source-status-unreviewed' });
    }
    if (review.qualifies === true && (unreviewed.size > 0 || stale.size > 0 || claimsReviewed !== true)) {
      pushFailure(failures, 'self-certified-review', { reason: 'qualifies-without-evidence' });
    }
    if (claimsReviewed !== true) warnings.push({ code: 'source-unreviewed' });
    for (const articleId of [...unreviewed].sort(compareStrings)) warnings.push({ code: 'critical-unreviewed', articleId });
    for (const articleId of [...stale].sort(compareStrings)) warnings.push({ code: 'critical-stale', articleId });
    if (review.benchmark?.reviewed !== true) warnings.push({ code: 'benchmark-unreviewed' });
  }

  // --- optional source expectations (version drift) -----------------------
  if (typeof config.expectedSourceVersion === 'string' && generatedFrom?.version !== config.expectedSourceVersion) {
    pushFailure(failures, 'source-version-mismatch', { expected: config.expectedSourceVersion, actual: generatedFrom?.version ?? null });
  }
  if (typeof config.expectedSourceHash === 'string' && generatedFrom?.sourceHash !== config.expectedSourceHash) {
    pushFailure(failures, 'source-hash-drift', { expected: config.expectedSourceHash, actual: generatedFrom?.sourceHash ?? null });
  }
  if (typeof config.expectedExportDigest === 'string' && manifest?.exportDigest !== config.expectedExportDigest) {
    pushFailure(failures, 'export-digest-unexpected', { expected: config.expectedExportDigest, actual: manifest?.exportDigest ?? null });
  }
  if (config.source !== undefined) {
    if (!isRecord(config.source)) {
      pushFailure(failures, 'invalid-expected-source');
    } else {
      if (config.source.schema !== generatedFrom?.schema) {
        pushFailure(failures, 'source-schema-mismatch', { expected: config.source.schema ?? null, actual: generatedFrom?.schema ?? null });
      }
      if (config.source.version !== generatedFrom?.version) {
        pushFailure(failures, 'source-version-mismatch', { expected: config.source.version ?? null, actual: generatedFrom?.version ?? null });
      }
      let sourceHash = null;
      try {
        sourceHash = helpSourceHash(config.source);
      } catch (error) {
        pushFailure(failures, 'invalid-expected-source', { message: asString(error?.message) });
      }
      if (sourceHash !== null && sourceHash !== generatedFrom?.sourceHash) {
        pushFailure(failures, 'source-hash-drift', { expected: sourceHash, actual: generatedFrom?.sourceHash ?? null });
      }
    }
  }

  // --- opt-in strict gates -------------------------------------------------
  if (config.requireCoverage === true) {
    const coverageFailures = isRecord(bundle.coverage) && Array.isArray(bundle.coverage.failures)
      ? bundle.coverage.failures
      : [{ code: 'missing-coverage', message: 'bundle has no coverage report' }];
    for (const failure of coverageFailures) {
      failures.push({ ...(isRecord(failure) ? failure : { code: 'invalid-coverage-failure' }), gate: 'coverage' });
    }
  }
  if (config.requireReviewed === true) {
    for (const warning of warnings) failures.push({ ...warning, gate: 'review' });
  }

  return validationResult(bundle, failures, warnings);
}

function validationResult(bundle, failures, warnings) {
  const byCode = {};
  for (const failure of failures) byCode[failure.code] = (byCode[failure.code] ?? 0) + 1;
  const coverageOk = isRecord(bundle) && isRecord(bundle.coverage) && bundle.coverage.ok === true;
  const reviewReady = isRecord(bundle) && isRecord(bundle.review) && warnings.length === 0;
  return {
    schema: HELP_BUNDLE_VALIDATION_SCHEMA,
    ok: failures.length === 0,
    valid: failures.length === 0,
    failures,
    warnings,
    summary: {
      failures: failures.length,
      warnings: warnings.length,
      byCode,
      criticalUnreviewed: warnings.filter((warning) => warning.code === 'critical-unreviewed').length,
    },
    exportDigest: isRecord(bundle) && isRecord(bundle.manifest) ? bundle.manifest.exportDigest ?? null : null,
    sourceVersion: isRecord(bundle) && isRecord(bundle.generatedFrom) ? bundle.generatedFrom.version ?? null : null,
    coverageOk,
    reviewReady,
    releaseReady: failures.length === 0 && coverageOk && reviewReady,
  };
}
