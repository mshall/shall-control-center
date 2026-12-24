// V10 H01/H06/H08 — read-only local help runtime adapter (SW-324).
//
// Loads the ONE versioned help source `docs/help/shall-help.v1.json` from a
// path derived from THIS module file (never from a request), builds the cached
// in-memory helpCenter index plus the deterministic helpBundle, validates the
// bundle with helpBundle.validateHelpBundle, and serves strictly GET-only,
// instance-owner-gated read endpoints under /api/v1/help.
//
// Hard limits of this slice:
//   - No write, action, prompt, settings or permission endpoint exists here.
//     Reading, searching or opening help never invokes the action it explains.
//   - No network, no external search, no workspace/private content. The only
//     corpus is the bundled versioned help source. No clock/timer drives the
//     cache.
//   - Source path is module-relative by default. An explicit `sourcePath`
//     option exists for tests only; HTTP request fields (query/body/header)
//     are never used as a filesystem path.
//   - w667 UX help search: `/api/v1/help/search` accepts optional metadata
//     scope filters (screen / helpId / articleId / anchor) that narrow the
//     pure search corpus without changing ranking, and `/api/v1/help/context`
//     resolves interactiveEntries helpIds deterministically. Both read the
//     SAME cached source/index; unknown scope values match nothing rather
//     than widening to the whole corpus. No new write, network or fs path.
//   - Responses report the source's honest status: reviewed=false,
//     coverageStatus='red', pendingReview=18 (critical articles awaiting
//     independent review) and the generated bundle export digest. The
//     packaged/offlinePackaged flags are true only after a module-relative
//     help/help-package.json (SW-336 packaging metadata) verifies against the
//     loaded source and bundle with matching schema + source/bundle digests
//     (SW-380 provenance). A repo checkout, missing metadata, corruption or any
//     digest mismatch stays false and exposes packaging.reason + problems.
//   - A missing/corrupt/invalid source never crashes the app: the load state is
//     cached as unavailable and every help route answers 503 with a structured
//     `unavailable:true` body.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HELP_SOURCE_SCHEMA,
  buildHelpIndex,
  searchHelp,
  getHelpArticle,
} from '../../../packages/shall-product/src/helpCenter.js';
import {
  buildHelpBundle,
  validateHelpBundle,
} from '../../../packages/shall-product/src/helpBundle.js';
import {
  DEFAULT_HELP_PACKAGE_METADATA_PATH,
  HELP_PACKAGE_METADATA_RELATIVE_PATH,
  HELP_PACKAGING_PROVENANCE_SCHEMA,
  inspectHelpPackagingProvenance,
} from './helpPackagedProvenance.js';

export {
  DEFAULT_HELP_PACKAGE_METADATA_PATH,
  HELP_PACKAGE_METADATA_RELATIVE_PATH,
  HELP_PACKAGING_PROVENANCE_SCHEMA,
} from './helpPackagedProvenance.js';

export const HELP_RUNTIME_SCHEMA = 'shall.help.runtime.v1';
export const HELP_RUNTIME_STATUS_SCHEMA = 'shall.help.runtime.status.v1';
export const HELP_RUNTIME_META_SCHEMA = 'shall.help.runtime.meta.v1';
export const HELP_RUNTIME_BUNDLE_VIEW_SCHEMA = 'shall.help.runtime.bundleView.v1';
export const HELP_RUNTIME_MANIFEST_SCHEMA = 'shall.help.runtime.manifest.v1';
export const HELP_RUNTIME_ASSETS_SCHEMA = 'shall.help.runtime.assets.v1';
export const HELP_RUNTIME_INDEX_SCHEMA = 'shall.help.runtime.index.v1';
export const HELP_RUNTIME_UNAVAILABLE_SCHEMA = 'shall.help.runtime.unavailable.v1';
export const HELP_RUNTIME_ERROR_SCHEMA = 'shall.help.runtime.error.v1';
export const HELP_RUNTIME_CONTEXT_SCHEMA = 'shall.help.runtime.context.v1';

// Search caps mirror the pure helpCenter core (MAX_QUERY_CHARS / DEFAULT_LIMIT
// / MAX_LIMIT). The pure module stays authoritative: these are advertised, not
// re-implemented.
export const HELP_RUNTIME_LIMITS = Object.freeze({
  maxQueryChars: 500,
  defaultLimit: 5,
  maxLimit: 50,
  maxContextMatches: 50,
  maxScopeChars: 200,
});

export const HELP_SOURCE_RELATIVE_PATH = 'docs/help/shall-help.v1.json';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
// Absolute path derived from this module's own location: <repo>/docs/help/...
export const DEFAULT_HELP_SOURCE_PATH = path.resolve(MODULE_DIR, '../../../docs/help/shall-help.v1.json');

const READ_METHOD = 'GET';

export const HELP_RUNTIME_ROUTES = Object.freeze([
  Object.freeze({ method: READ_METHOD, path: '/api/v1/help', purpose: 'read-only route index + honesty metadata' }),
  Object.freeze({ method: READ_METHOD, path: '/api/v1/help/status', purpose: 'availability, source/bundle digests, review + coverage honesty' }),
  Object.freeze({ method: READ_METHOD, path: '/api/v1/help/bundle?locale=', purpose: 'locale-scoped articles, navigation, error codes, flags, assets, review' }),
  Object.freeze({ method: READ_METHOD, path: '/api/v1/help/search?q=&locale=&limit=&category=&localeFallback=&screen=&helpId=&articleId=&anchor=', purpose: 'pure helpCenter search results and top ranks, optionally scoped by article metadata' }),
  Object.freeze({ method: READ_METHOD, path: '/api/v1/help/context?helpId=&articleId=&screen=&anchor=&locale=&limit=', purpose: 'deterministic contextual lookup over interactiveEntries helpIds (read-only); limit 1..50, total/returned/truncated reported' }),
  Object.freeze({ method: READ_METHOD, path: '/api/v1/help/article?slug=&locale=', purpose: 'one article by slug (or id / ref) with explicit translation fallback' }),
  Object.freeze({ method: READ_METHOD, path: '/api/v1/help/manifest', purpose: 'validated bundle manifest + validation summary' }),
  Object.freeze({ method: READ_METHOD, path: '/api/v1/help/assets', purpose: 'bundle asset manifest/content (baseline: empty)' }),
]);

export class HelpRuntimeUnavailableError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'HelpRuntimeUnavailableError';
    this.code = code;
    this.details = details;
    this.status = 503;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// ---------------------------------------------------------------------------
// w667 UX help search — deterministic contextual scoping/retrieval.
//
// Everything below is derived from the SAME cached source + index: no extra
// filesystem read, no network, no write. A scope is a metadata filter (article
// screens, interactiveEntries helpIds, article ids, section anchors) over the
// existing pure search corpus. Unknown scope values match nothing; they never
// silently widen to the whole corpus.
// ---------------------------------------------------------------------------

const SCOPE_KEYS = Object.freeze(['screen', 'helpId', 'articleId', 'anchor']);

/**
 * Read optional scope filters from direct runtime params (w675 F2).
 *  - every key undefined -> { present: false } (ordinary unscoped call)
 *  - any key supplied (including null) but not a string, or blank after trim -> invalidKeys and
 *    callers MUST fail closed (zero results), never widen to the whole corpus
 *  - valid strings are trimmed and bounded; an over-long value cannot match a
 *    known id, so it fails closed as an unknown (never as "no scope")
 */
function readScopeInput(input) {
  const source = isRecord(input) ? input : {};
  const supplied = SCOPE_KEYS.filter((key) => source[key] !== undefined);
  const filter = { screen: '', helpId: '', articleId: '', anchor: '' };
  if (supplied.length === 0) return { present: false, invalidKeys: [], filter };
  const invalidKeys = [];
  for (const key of supplied) {
    const raw = source[key];
    if (typeof raw !== 'string') { invalidKeys.push(key); continue; }
    const trimmed = raw.trim();
    if (!trimmed) { invalidKeys.push(key); continue; }
    filter[key] = trimmed.slice(0, HELP_RUNTIME_LIMITS.maxScopeChars);
  }
  return { present: true, invalidKeys, filter };
}

/** Article ids that satisfy EVERY supplied scope filter, in source order. */
function scopedArticleIds(source, filter) {
  const articles = Array.isArray(source?.articles) ? source.articles.filter(isRecord) : [];
  const entries = Array.isArray(source?.interactiveEntries) ? source.interactiveEntries.filter(isRecord) : [];
  const includesValue = (value, list) => Array.isArray(list) && list.includes(value);
  let ids = null; // null until the first filter is applied
  const narrow = (next) => {
    const set = new Set(next);
    ids = ids === null ? set : new Set([...ids].filter((id) => set.has(id)));
  };
  if (filter.screen) narrow(articles.filter((article) => includesValue(filter.screen, article.screens)).map((article) => article.id));
  if (filter.helpId) narrow(entries.filter((entry) => entry.helpId === filter.helpId).map((entry) => entry.articleId));
  if (filter.articleId) narrow(articles.filter((article) => article.id === filter.articleId).map((article) => article.id));
  if (filter.anchor) {
    narrow(articles.filter((article) => includesValue(filter.anchor, article.anchors)
      || Object.values(isRecord(article.locales) ? article.locales : {}).some((content) => isRecord(content)
        && Array.isArray(content.body)
        && content.body.some((section) => isRecord(section) && section.id === filter.anchor))).map((article) => article.id));
  }
  if (ids === null) return null;
  return articles.filter((article) => ids.has(article.id)).map((article) => article.id);
}

/** A shallow index view over the scoped docs: scoring/vocab stay global. */
function scopedSearchIndex(index, articleIds) {
  const allowed = new Set(articleIds);
  return { ...index, docs: index.docs.filter((doc) => allowed.has(doc.articleId)) };
}

function localizedContentOf(article, locale) {
  const locales = isRecord(article?.locales) ? article.locales : null;
  return locales && isRecord(locales[locale]) ? locales[locale] : null;
}

function localizedAccessibleName(entry, locale) {
  const names = isRecord(entry?.accessibleName) ? entry.accessibleName : null;
  if (!names) return null;
  if (typeof names[locale] === 'string' && names[locale]) return names[locale];
  for (const candidate of Object.values(names)) if (typeof candidate === 'string' && candidate) return candidate;
  return null;
}

function scopeEchoOf(filter, articleIds, invalidKeys = []) {
  return {
    screen: filter.screen || null,
    helpId: filter.helpId || null,
    articleId: filter.articleId || null,
    anchor: filter.anchor || null,
    invalid: invalidKeys.length > 0,
    invalidKeys: [...invalidKeys],
    articleIds: [...articleIds],
    articleCount: articleIds.length,
  };
}

const ERROR_MESSAGES = Object.freeze({
  'help/source-unavailable': 'help source is unavailable in this runtime',
  'help/source-invalid-json': 'help source is not valid JSON',
  'help/source-invalid': 'help source is invalid',
  'help/bundle-invalid': 'help bundle failed validation',
  'help/index-invalid': 'help index could not be built',
  'help/load-failed': 'help runtime could not load the source',
});

function unavailableFailure(code, reason, details = {}) {
  return {
    ok: false,
    error: {
      code,
      reason,
      message: ERROR_MESSAGES[code] ?? 'help is unavailable in this runtime',
      details: isRecord(details) ? details : {},
    },
  };
}

function failureCodesOf(validation) {
  const failures = Array.isArray(validation?.failures) ? validation.failures : [];
  const codes = [];
  for (const failure of failures) {
    const code = isRecord(failure) && typeof failure.code === 'string' ? failure.code : null;
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes.sort();
}

function safeClockMs(now) {
  try {
    const raw = typeof now === 'function' ? now() : Date.now();
    const ms = raw instanceof Date ? raw.getTime() : Number(raw);
    return Number.isFinite(ms) ? ms : Date.now();
  } catch {
    return Date.now();
  }
}

/**
 * Build one runtime adapter for a createApp instance. The source is loaded
 * lazily on the first help request and cached for the lifetime of this runtime
 * object (no TTL, no per-request file read, no filesystem watch). A process
 * restart / new runtime object is the only way a changed source version is
 * picked up.
 */
export function createHelpRuntime(options = {}) {
  const config = isRecord(options) ? options : {};
  const sourcePath = typeof config.sourcePath === 'string' && config.sourcePath.trim()
    ? path.resolve(config.sourcePath)
    : DEFAULT_HELP_SOURCE_PATH;
  // Test-only seam like sourcePath: the default is derived from THIS module's
  // own location (<runtime-root>/help/help-package.json), never a request field.
  const packageMetadataPath = typeof config.packageMetadataPath === 'string' && config.packageMetadataPath.trim()
    ? path.resolve(config.packageMetadataPath)
    : DEFAULT_HELP_PACKAGE_METADATA_PATH;
  const now = typeof config.now === 'function' ? config.now : Date.now;
  /** @type {null | {ok: true, source: object, bundle: object, validation: object, index: object, packaging: object, loadedAt: string, loadCount: number} | {ok: false, error: object}} */
  let state = null;
  let loadCount = 0;

  const load = () => {
    if (state) return state;
    loadCount += 1;
    try {
      let sourceBytes;
      try {
        sourceBytes = readFileSync(sourcePath);
      } catch (error) {
        const reason = error && error.code === 'ENOENT' ? 'source-missing' : 'source-unreadable';
        state = unavailableFailure('help/source-unavailable', reason, {
          cause: typeof error?.code === 'string' ? error.code : null,
        });
        return state;
      }
      let source;
      try {
        source = JSON.parse(sourceBytes.toString('utf8'));
      } catch {
        state = unavailableFailure('help/source-invalid-json', 'source-invalid-json');
        return state;
      }
      if (!isRecord(source)
        || source.schema !== HELP_SOURCE_SCHEMA
        || typeof source.version !== 'string' || !source.version.trim()
        || !Array.isArray(source.articles) || source.articles.length === 0) {
        state = unavailableFailure('help/source-invalid', 'source-schema-invalid');
        return state;
      }
      let bundle;
      try {
        bundle = buildHelpBundle(source);
      } catch (error) {
        state = unavailableFailure('help/source-invalid', 'bundle-build-failed', {
          cause: typeof error?.code === 'string' ? error.code : null,
        });
        return state;
      }
      let validation;
      try {
        validation = validateHelpBundle(bundle, { source });
      } catch {
        state = unavailableFailure('help/bundle-invalid', 'bundle-validation-threw');
        return state;
      }
      if (!isRecord(validation) || validation.ok !== true) {
        state = unavailableFailure('help/bundle-invalid', 'bundle-validation-failed', {
          failures: Array.isArray(validation?.failures) ? validation.failures.length : null,
          failureCodes: failureCodesOf(validation),
        });
        return state;
      }
      let index;
      try {
        index = buildHelpIndex(source);
      } catch (error) {
        state = unavailableFailure('help/index-invalid', 'index-build-failed', {
          cause: typeof error?.code === 'string' ? error.code : null,
        });
        return state;
      }
      // SW-380: packaged flags are DERIVED from module-relative packaging
      // provenance, not hard-coded. A metadata read/parse failure must never
      // make help unavailable; it only keeps the packaged flags false.
      let packaging;
      try {
        packaging = inspectHelpPackagingProvenance({
          metadataPath: packageMetadataPath,
          sourcePath,
          sourceBytes,
          source,
          bundle,
        });
      } catch {
        packaging = {
          schema: HELP_PACKAGING_PROVENANCE_SCHEMA,
          packaged: false,
          verified: false,
          reason: 'provenance-check-failed',
          metadataPath: HELP_PACKAGE_METADATA_RELATIVE_PATH,
          metadataFound: false,
          metadataSchema: null,
          metadataVersion: null,
          metadataSha256: null,
          sourcePath: HELP_SOURCE_RELATIVE_PATH,
          sourceSha256: null,
          sourceHash: bundle.manifest?.sourceHash ?? null,
          sourceVersion: source.version ?? null,
          bundlePath: 'help/help-bundle.json',
          bundleSha256: null,
          bundleExportDigest: bundle.manifest?.exportDigest ?? null,
          bundleVersion: bundle.version ?? null,
          problems: ['provenance-check-failed'],
        };
      }
      state = {
        ok: true,
        source,
        bundle,
        validation,
        index,
        packaging,
        loadedAt: new Date(safeClockMs(now)).toISOString(),
        loadCount,
      };
      return state;
    } catch {
      // Belt and braces: an unexpected loader failure must never crash createApp
      // or a request; the state is cached so the next request answers 503.
      state = unavailableFailure('help/load-failed', 'unexpected-load-failure');
      return state;
    }
  };

  const loadOrThrow = () => {
    const current = load();
    if (!current.ok) {
      throw new HelpRuntimeUnavailableError(current.error.code, current.error.message, {
        reason: current.error.reason,
        ...current.error.details,
      });
    }
    return current;
  };

  const metaOf = (current) => {
    const { bundle, source, validation } = current;
    const packaging = isRecord(current.packaging) ? current.packaging : null;
    const packaged = packaging?.packaged === true;
    const review = isRecord(bundle.review) ? bundle.review : {};
    const coverage = isRecord(bundle.coverage) ? bundle.coverage : {};
    const queue = isRecord(source.reviewQueue) ? source.reviewQueue : {};
    const counts = isRecord(queue.pendingCounts) ? queue.pendingCounts : {};
    const unreviewed = Array.isArray(review.critical?.unreviewed) ? review.critical.unreviewed.length : null;
    const pendingReview = Number.isInteger(counts.criticalArticles) ? counts.criticalArticles : unreviewed;
    const pendingReviewArticles = Number.isInteger(counts.articles) ? counts.articles : null;
    return {
      schema: HELP_RUNTIME_META_SCHEMA,
      readOnly: true,
      noAction: true,
      writes: false,
      network: false,
      reviewed: review.reviewed === true,
      coverageStatus: coverage.ok === true ? 'green' : 'red',
      coverageOk: coverage.ok === true,
      pendingReview,
      pendingReviewArticles,
      releaseReady: validation.releaseReady === true,
      // SW-380: derived from verified module-relative packaging metadata only.
      // Repo checkout / missing / corrupt / mismatched metadata stays false.
      offlinePackaged: packaged,
      packaged,
      packaging: packaging === null ? null : {
        ...packaging,
        problems: Array.isArray(packaging.problems) ? [...packaging.problems] : [],
      },
      generatedBundleHash: bundle.manifest?.exportDigest ?? null,
      bundleSchema: bundle.schema ?? null,
      bundleVersion: bundle.version ?? null,
      sourceSchema: source.schema ?? null,
      sourceVersion: source.version ?? null,
      sourceHash: bundle.manifest?.sourceHash ?? null,
    };
  };

  const unavailableStatus = (error) => ({
    schema: HELP_RUNTIME_STATUS_SCHEMA,
    ok: false,
    available: false,
    unavailable: true,
    readOnly: true,
    noAction: true,
    writes: false,
    network: false,
    code: error.code,
    error: error.message,
    reason: error.reason ?? null,
    details: isRecord(error.details) ? error.details : {},
  });

  /** Status payload; never throws. Callers map available:false to HTTP 503. */
  const getStatus = () => {
    const current = load();
    if (!current.ok) return unavailableStatus(current.error);
    const { bundle, source, validation } = current;
    const coverage = isRecord(bundle.coverage) ? bundle.coverage : {};
    const review = isRecord(bundle.review) ? bundle.review : {};
    const meta = metaOf(current);
    return {
      ...meta,
      schema: HELP_RUNTIME_STATUS_SCHEMA,
      ok: true,
      available: true,
      source: {
        schema: source.schema ?? null,
        version: source.version ?? null,
        sourceStatus: source.sourceStatus ?? null,
        updatedAt: source.updatedAt ?? null,
        evaluatedAt: source.evaluatedAt ?? null,
        behaviorBaseline: isRecord(source.policy) ? source.policy.behaviorBaseline ?? null : null,
        origin: current.packaging?.packaged === true ? 'module-relative-packaged-file' : 'module-relative-repo-file',
        relativePath: HELP_SOURCE_RELATIVE_PATH,
      },
      bundle: {
        schema: bundle.schema ?? null,
        version: bundle.version ?? null,
        manifestSchema: bundle.manifest?.schema ?? null,
        exportDigest: bundle.manifest?.exportDigest ?? null,
        sourceHash: bundle.manifest?.sourceHash ?? null,
        generatedAt: bundle.generatedAt ?? null,
        contentStats: bundle.manifest?.contentStats ?? null,
      },
      validation: {
        ok: validation.ok === true,
        failures: Array.isArray(validation.failures) ? validation.failures.length : 0,
        warnings: Array.isArray(validation.warnings) ? validation.warnings.length : 0,
        summary: validation.summary ?? null,
        coverageOk: validation.coverageOk === true,
        reviewReady: validation.reviewReady === true,
        releaseReady: validation.releaseReady === true,
      },
      coverage: {
        status: coverage.ok === true ? 'green' : 'red',
        ok: coverage.ok === true,
        asOf: coverage.asOf ?? null,
        summary: coverage.summary ?? null,
        failureCount: Array.isArray(coverage.failures) ? coverage.failures.length : null,
      },
      review: {
        reviewed: review.reviewed === true,
        status: review.status ?? null,
        qualifies: review.qualifies === true,
        criticalTotal: review.critical?.total ?? null,
        criticalVerified: review.critical?.verified ?? null,
        benchmarkReviewed: review.benchmark?.reviewed === true,
      },
      locales: Array.isArray(bundle.locale?.locales) ? [...bundle.locale.locales] : [],
      requiredLocales: Array.isArray(bundle.locale?.requiredLocales) ? [...bundle.locale.requiredLocales] : [],
      defaultLocale: bundle.locale?.defaultLocale ?? null,
      fallbackLocale: bundle.locale?.fallbackLocale ?? null,
      limits: { ...HELP_RUNTIME_LIMITS },
      routes: HELP_RUNTIME_ROUTES,
      cache: {
        mode: 'in-memory-process',
        loadedAt: current.loadedAt,
        loadCount: current.loadCount,
        ttlMs: null,
        invalidatesOn: ['process-restart', 'source-version-change-on-restart'],
        sourceWatch: false,
      },
    };
  };

  /** Honour metadata for every content response; throws when unavailable. */
  const meta = () => metaOf(loadOrThrow());

  /**
   * Pure helpCenter search on the cached index. Same query options/results.
   * When scope filters are supplied, the pure locale fallback stays
   * conditional and explicit: it is tried only at zero hits in the requested
   * locale when localeFallback !== false (same scope), and fallback{} reports
   * it. A supplied-but-invalid scope never widens to the unscoped corpus.
   */
  const search = (params = {}) => {
    const current = loadOrThrow();
    const input = isRecord(params) ? params : {};
    const query = typeof input.q === 'string' ? input.q : '';
    const options = {};
    if (typeof input.locale === 'string' && input.locale) options.locale = input.locale;
    if (typeof input.category === 'string' && input.category) options.category = input.category;
    if (input.limit !== undefined && input.limit !== null && input.limit !== '') options.limit = input.limit;
    if (input.localeFallback === false) options.localeFallback = false;
    const scope = readScopeInput(input);
    if (!scope.present) return searchHelp(current.index, query, options);
    if (scope.invalidKeys.length > 0) {
      // w675 F2: a supplied but invalid/blank scope fails closed — it never
      // widens to the unscoped corpus. Same empty-result shape as an unknown
      // scope value, with scope.invalid / scope.invalidKeys saying why.
      const empty = searchHelp(scopedSearchIndex(current.index, []), query, options);
      return { ...empty, scope: scopeEchoOf(scope.filter, [], scope.invalidKeys) };
    }
    const articleIds = scopedArticleIds(current.source, scope.filter) ?? [];
    const result = searchHelp(scopedSearchIndex(current.index, articleIds), query, options);
    return { ...result, scope: scopeEchoOf(scope.filter, articleIds) };
  };

  /**
   * w667 — deterministic contextual lookup over the SAME cached source.
   * Supplied filters (screen / helpId / articleId / anchor) are ANDed; no
   * filter returns zero matches (never the whole corpus). Whitespace-only or
   * non-string scope values fail closed exactly like unknown values (w675 F2).
   * `limit` defaults to HELP_RUNTIME_LIMITS.maxContextMatches (50) and is
   * clamped to 1..50; `total` is the full match count and `returned` /
   * `truncated` report the page truthfully (w675 F1). No request value is
   * used as a filesystem path and nothing is written or invoked.
   */
  const context = (params = {}) => {
    const current = loadOrThrow();
    const input = isRecord(params) ? params : {};
    const localeMeta = isRecord(current.bundle.locale) ? current.bundle.locale : {};
    const defaultLocale = localeMeta.defaultLocale ?? current.source.defaultLocale ?? 'en';
    const locales = Array.isArray(localeMeta.locales) ? localeMeta.locales : [];
    const requestedLocale = typeof input.locale === 'string' && input.locale ? input.locale : defaultLocale;
    let locale = requestedLocale;
    let localeFallback = { used: false, requestedLocale, resultLocale: locale, reason: null };
    if (!locales.includes(locale)) {
      locale = defaultLocale;
      localeFallback = { used: true, requestedLocale, resultLocale: locale, reason: 'unsupported-locale' };
    }
    const rawLimit = input.limit;
    const numericLimit = Number(rawLimit);
    const limit = rawLimit === undefined || rawLimit === null || rawLimit === ''
      ? HELP_RUNTIME_LIMITS.maxContextMatches
      : (Number.isFinite(numericLimit)
        ? Math.min(HELP_RUNTIME_LIMITS.maxContextMatches, Math.max(1, Math.trunc(numericLimit)))
        : HELP_RUNTIME_LIMITS.maxContextMatches);
    const scope = readScopeInput(input);
    const filter = scope.filter;
    const hasFilter = scope.present && scope.invalidKeys.length === 0
      && Boolean(filter.screen || filter.helpId || filter.articleId || filter.anchor);
    const articleIds = hasFilter ? (scopedArticleIds(current.source, filter) ?? []) : [];
    const allowed = new Set(articleIds);
    const articles = Array.isArray(current.source.articles) ? current.source.articles.filter(isRecord) : [];
    const articleById = new Map(articles.map((article) => [article.id, article]));
    const entries = Array.isArray(current.source.interactiveEntries) ? current.source.interactiveEntries.filter(isRecord) : [];
    const matches = [];
    if (hasFilter) {
      for (const entry of entries) {
        if (!allowed.has(entry.articleId)) continue;
        if (filter.helpId && entry.helpId !== filter.helpId) continue;
        if (filter.anchor && entry.anchor !== filter.anchor) continue;
        const article = articleById.get(entry.articleId);
        if (!article) continue;
        const content = localizedContentOf(article, locale) ?? localizedContentOf(article, defaultLocale);
        const body = Array.isArray(content?.body) ? content.body : [];
        const section = body.find((row) => isRecord(row) && row.id === entry.anchor) ?? null;
        const slug = article.slug ?? article.id;
        matches.push({
          helpId: entry.helpId ?? entry.id ?? null,
          kind: entry.kind ?? null,
          contentId: entry.contentId ?? null,
          articleId: entry.articleId,
          slug,
          anchor: entry.anchor ?? null,
          title: localizedAccessibleName(entry, locale),
          articleTitle: typeof content?.title === 'string' ? content.title : null,
          section: section ? { id: section.id, heading: section.heading ?? '', text: section.text ?? '' } : null,
          deepLink: `${slug}#${entry.anchor ?? ''}`,
          readOnly: true,
          noAction: true,
        });
      }
    }
    const relatedArticles = articleIds.map((id) => {
      const article = articleById.get(id);
      if (!article) return null;
      const content = localizedContentOf(article, locale) ?? localizedContentOf(article, defaultLocale);
      return {
        articleId: article.id,
        slug: article.slug ?? article.id,
        title: typeof content?.title === 'string' ? content.title : null,
        category: article.category ?? 'uncategorized',
        criticalSafety: article.criticalSafety === true,
        screens: Array.isArray(article.screens) ? [...article.screens] : [],
        anchors: Array.isArray(article.anchors) ? [...article.anchors] : [],
      };
    }).filter(Boolean);
    return {
      schema: HELP_RUNTIME_CONTEXT_SCHEMA,
      readOnly: true,
      noAction: true,
      writes: false,
      network: false,
      requestedLocale,
      locale,
      defaultLocale,
      fallback: localeFallback,
      filter: {
        screen: filter.screen || null,
        helpId: filter.helpId || null,
        articleId: filter.articleId || null,
        anchor: filter.anchor || null,
      },
      scopeInvalid: scope.invalidKeys.length > 0,
      invalidScopeKeys: [...scope.invalidKeys],
      limit,
      total: matches.length,
      returned: Math.min(matches.length, limit),
      truncated: matches.length > limit,
      matches: matches.slice(0, limit),
      articles: relatedArticles,
    };
  };

  /** Pure helpCenter article resolution on the cached index. */
  const article = (params = {}) => {
    const current = loadOrThrow();
    const input = isRecord(params) ? params : {};
    const ref = typeof input.ref === 'string' ? input.ref : '';
    const locale = typeof input.locale === 'string' && input.locale ? input.locale : undefined;
    return getHelpArticle(current.index, ref, locale);
  };

  /** Locale-scoped view derived from the SAME validated bundle (no re-read). */
  const bundleView = (requestedLocale) => {
    const current = loadOrThrow();
    const bundle = current.bundle;
    const localeMeta = isRecord(bundle.locale) ? bundle.locale : {};
    const defaultLocale = localeMeta.defaultLocale ?? null;
    const locales = Array.isArray(localeMeta.locales) ? localeMeta.locales : [];
    const requested = typeof requestedLocale === 'string' && requestedLocale ? requestedLocale : defaultLocale;
    let resolved = requested;
    let fallback = { used: false, requestedLocale: requested, resultLocale: requested, reason: null };
    if (!locales.includes(requested)) {
      resolved = defaultLocale;
      fallback = { used: true, requestedLocale: requested, resultLocale: resolved, reason: 'unsupported-locale' };
    }
    const articles = bundle.articles?.byLocale?.[resolved] ?? [];
    const navigation = bundle.navigation?.byLocale?.[resolved] ?? [];
    return {
      schema: HELP_RUNTIME_BUNDLE_VIEW_SCHEMA,
      bundleSchema: bundle.schema ?? null,
      bundleVersion: bundle.version ?? null,
      generatedFrom: bundle.generatedFrom ?? null,
      generatedAt: bundle.generatedAt ?? null,
      requestedLocale: requested,
      locale: resolved,
      fallback,
      defaultLocale,
      fallbackLocale: localeMeta.fallbackLocale ?? null,
      locales: [...locales],
      requiredLocales: Array.isArray(localeMeta.requiredLocales) ? [...localeMeta.requiredLocales] : [],
      localeNames: localeMeta.localeNames ?? {},
      localeDirections: isRecord(current.source.localeDirections) ? current.source.localeDirections : {},
      categories: localeMeta.categories ?? {},
      uiText: localeMeta.uiText ?? {},
      statusLabels: localeMeta.statusLabels ?? {},
      navigation,
      articles,
      errorCodes: bundle.errorCodes ?? [],
      flags: bundle.flags ?? [],
      assets: bundle.assets ?? { manifest: [], content: {} },
      coverage: bundle.coverage ?? null,
      review: bundle.review ?? null,
      manifest: bundle.manifest ?? null,
    };
  };

  const manifestView = () => {
    const current = loadOrThrow();
    const { bundle, validation } = current;
    return {
      schema: HELP_RUNTIME_MANIFEST_SCHEMA,
      manifest: bundle.manifest ?? null,
      generatedFrom: bundle.generatedFrom ?? null,
      generatedAt: bundle.generatedAt ?? null,
      validation: {
        ok: validation.ok === true,
        failures: Array.isArray(validation.failures) ? validation.failures.length : 0,
        warnings: Array.isArray(validation.warnings) ? validation.warnings.length : 0,
        summary: validation.summary ?? null,
        coverageOk: validation.coverageOk === true,
        reviewReady: validation.reviewReady === true,
        releaseReady: validation.releaseReady === true,
      },
    };
  };

  const assetsView = () => {
    const current = loadOrThrow();
    return {
      schema: HELP_RUNTIME_ASSETS_SCHEMA,
      assets: current.bundle.assets?.manifest ?? [],
      content: current.bundle.assets?.content ?? {},
    };
  };

  return {
    schema: HELP_RUNTIME_SCHEMA,
    sourcePath,
    getStatus,
    meta,
    search,
    context,
    article,
    bundleView,
    manifestView,
    assetsView,
    /** Test/inspection helper: forces (and returns) the cached load state. */
    getLoadState: () => load(),
  };
}

function unavailableResponse(c, error) {
  c.header('cache-control', 'no-store');
  if (error instanceof HelpRuntimeUnavailableError) {
    return c.json({
      schema: HELP_RUNTIME_UNAVAILABLE_SCHEMA,
      ok: false,
      available: false,
      unavailable: true,
      code: error.code,
      error: error.message,
      reason: error.details?.reason ?? null,
      details: error.details ?? {},
      readOnly: true,
      noAction: true,
      writes: false,
      network: false,
    }, 503);
  }
  return c.json({
    schema: HELP_RUNTIME_UNAVAILABLE_SCHEMA,
    ok: false,
    available: true,
    code: 'help/internal-error',
    error: 'help request failed',
    readOnly: true,
    noAction: true,
  }, 500);
}

/**
 * Register the read-only help routes on an existing Hono app. Every route is
 * GET-only. The central app auth gate runs first: signed-out callers get 401
 * and signed-in non-owners get 403 for the whole /api/v1/help prefix. If the
 * runtime is unavailable, every route answers 503 with a structured body.
 */
export function registerHelpRoutes(app, runtime) {
  if (!app || typeof app.get !== 'function') {
    throw new TypeError('registerHelpRoutes requires a Hono app with app.get');
  }
  if (!runtime || typeof runtime.search !== 'function' || typeof runtime.getStatus !== 'function') {
    throw new TypeError('registerHelpRoutes requires a createHelpRuntime() runtime');
  }

  app.get('/api/v1/help/status', (c) => {
    const status = runtime.getStatus();
    c.header('cache-control', 'no-store');
    return status.available === true ? c.json(status) : c.json(status, 503);
  });

  app.get('/api/v1/help', (c) => {
    try {
      return c.json({
        schema: HELP_RUNTIME_INDEX_SCHEMA,
        readOnly: true,
        noAction: true,
        routes: HELP_RUNTIME_ROUTES,
        meta: runtime.meta(),
      }, 200, { 'cache-control': 'no-store' });
    } catch (error) {
      return unavailableResponse(c, error);
    }
  });

  app.get('/api/v1/help/bundle', (c) => {
    try {
      const view = runtime.bundleView(c.req.query('locale'));
      return c.json({ ...view, meta: runtime.meta() }, 200, { 'cache-control': 'no-store' });
    } catch (error) {
      return unavailableResponse(c, error);
    }
  });

  app.get('/api/v1/help/search', (c) => {
    try {
      const meta = runtime.meta();
      const localeFallbackRaw = c.req.query('localeFallback');
      const localeFallback = localeFallbackRaw === undefined
        ? undefined
        : !(['0', 'false', 'no', 'off'].includes(String(localeFallbackRaw).toLowerCase()));
      const result = runtime.search({
        q: c.req.query('q'),
        locale: c.req.query('locale'),
        limit: c.req.query('limit'),
        category: c.req.query('category'),
        localeFallback,
        screen: c.req.query('screen'),
        helpId: c.req.query('helpId'),
        articleId: c.req.query('articleId'),
        anchor: c.req.query('anchor'),
      });
      return c.json({ ...result, meta }, 200, { 'cache-control': 'no-store' });
    } catch (error) {
      return unavailableResponse(c, error);
    }
  });

  app.get('/api/v1/help/context', (c) => {
    try {
      const meta = runtime.meta();
      const result = runtime.context({
        locale: c.req.query('locale'),
        screen: c.req.query('screen'),
        helpId: c.req.query('helpId'),
        articleId: c.req.query('articleId'),
        anchor: c.req.query('anchor'),
        limit: c.req.query('limit'),
      });
      return c.json({ ...result, meta }, 200, { 'cache-control': 'no-store' });
    } catch (error) {
      return unavailableResponse(c, error);
    }
  });

  app.get('/api/v1/help/article', (c) => {
    try {
      const meta = runtime.meta();
      const slug = c.req.query('slug');
      const id = c.req.query('id');
      const ref = c.req.query('ref');
      const chosen = [slug, id, ref].find((value) => typeof value === 'string' && value.trim());
      if (!chosen) {
        return c.json({
          schema: HELP_RUNTIME_ERROR_SCHEMA,
          ok: false,
          code: 'help/invalid-request',
          error: 'slug is required (slug, id or ref)',
          meta,
        }, 400, { 'cache-control': 'no-store' });
      }
      const article = runtime.article({ ref: chosen.trim(), locale: c.req.query('locale') });
      if (!article) {
        return c.json({
          schema: HELP_RUNTIME_ERROR_SCHEMA,
          ok: false,
          code: 'help/not-found',
          error: 'help article not found',
          ref: chosen.trim().slice(0, 200),
          meta,
        }, 404, { 'cache-control': 'no-store' });
      }
      return c.json({ ...article, meta }, 200, { 'cache-control': 'no-store' });
    } catch (error) {
      return unavailableResponse(c, error);
    }
  });

  app.get('/api/v1/help/manifest', (c) => {
    try {
      return c.json({ ...runtime.manifestView(), meta: runtime.meta() }, 200, { 'cache-control': 'no-store' });
    } catch (error) {
      return unavailableResponse(c, error);
    }
  });

  app.get('/api/v1/help/assets', (c) => {
    try {
      return c.json({ ...runtime.assetsView(), meta: runtime.meta() }, 200, { 'cache-control': 'no-store' });
    } catch (error) {
      return unavailableResponse(c, error);
    }
  });

  return app;
}
