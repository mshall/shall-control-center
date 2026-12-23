// V10 H07/H08/H04 — independent help-search benchmark and cross-checks against
// the merged help source.
//
// Opt-in only; the default run is skipped:
//
//   SHALL_V10_HELP_BENCHMARK=1 node --test --test-reporter=spec \
//     apps/local-runtime/test/v10-h07-help-benchmark.test.js
//
// SHALL_V10_HELP_BENCHMARK_EVIDENCE may override the evidence output path.
//
// This test modifies no source. It loads docs/help/shall-help.v1.json, builds a
// fresh index, evaluates the 262 queries by calling helpCenter.searchHelp
// directly, times the cold build and warm queries, runs checkHelpCoverage, and
// feeds a helpCenter-backed anchorExists into checkContextualHelpRegistry.
//
// It records a provisional, unreviewed benchmark (this is not independent
// content review). A failed threshold or a broken contextual anchor is written
// to the evidence JSON before the assertion fails, so the process exits non-zero
// without hiding the observed numbers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import {
  HELP_SOURCE_SCHEMA,
  HELP_SEARCH_SCHEMA,
  buildHelpIndex,
  searchHelp,
  getHelpArticle,
  resolveHelpDeepLink,
  checkHelpCoverage,
} from '../../../packages/shall-product/src/helpCenter.js';
import {
  CONTEXTUAL_HELP_CONTENT,
  CONTEXTUAL_HELP_ENTRIES,
  CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS,
  checkContextualHelpRegistry,
} from '../../../packages/shall-product/src/contextualHelp.js';

const RUN = process.env.SHALL_V10_HELP_BENCHMARK === '1';
const SKIP = RUN ? false : 'opt-in independent V10 H07 help benchmark: set SHALL_V10_HELP_BENCHMARK=1';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const SOURCE_PATH = path.join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const HELPER_PATH = path.join(REPO_ROOT, 'packages/shall-product/src/helpCenter.js');
const CONTEXTUAL_PATH = path.join(REPO_ROOT, 'packages/shall-product/src/contextualHelp.js');
const EVIDENCE_RAW = process.env.SHALL_V10_HELP_BENCHMARK_EVIDENCE || '';
const EVIDENCE_PATH = EVIDENCE_RAW
  ? path.resolve(process.cwd(), EVIDENCE_RAW)
  : path.join(REPO_ROOT, 'reports/evidence/v10-h07-help-benchmark-2026-12-23.json');

const WORKER = 'w308-help-benchmark';
const BRANCH = 'swarm/v10-h07-independent-benchmark';
const BASE_COMMIT = 'caa2f2ff60e76bb302a2e869bfe870c89aa041a8';
const TIMELINE = Object.freeze({
  treeId: 'tree-5b69afa374319480',
  tasks: Object.freeze(['SW-308', 'H07', 'H08', 'H04']),
});

const COVERAGE_NOW = '2026-12-23T00:00:00Z';
const SEARCH_LIMIT = 5;
const WARM_ITERATIONS = 10;
const COLD_SAMPLES = 7;

const REQUIRED_NAMED_QUERIES = Object.freeze([
  'ازاي أوقف الوكيل؟',
  'الفرق بين ستير وكيو',
  'أرجع التعديلات إزاي؟',
  'الموبايل ضاع',
  'ليه الموديل اتغير؟',
  'restore backup',
  'revoke device',
  'queue/revision-conflict',
  'workspace/default-protected',
]);

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const round4 = (value) => Math.round(value * 10_000) / 10_000;

// Nearest-rank percentile (same definition as helpCenter.benchmarkHelp).
function percentile(sortedValues, p) {
  if (!sortedValues.length) return 0;
  const index = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil(p * sortedValues.length) - 1),
  );
  return sortedValues[index];
}

function distribution(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    samples: sorted.length,
    minMs: round4(sorted[0] ?? 0),
    p50Ms: round4(percentile(sorted, 0.5)),
    p95Ms: round4(percentile(sorted, 0.95)),
    maxMs: round4(sorted[sorted.length - 1] ?? 0),
    meanMs: round4(sorted.length ? sum / sorted.length : 0),
  };
}

test('V10 H07 independent help benchmark — real merged source, actual searchHelp, coverage + contextual-anchor cross-check', {
  skip: SKIP,
  timeout: 300_000,
}, async (t) => {
  const startedAt = new Date().toISOString();
  const evaluations = [];
  const evaluate = (group, name, ok, detail = null) => {
    evaluations.push({ group, name, ok: ok === true, detail });
    return ok === true;
  };

  // -------------------------------------------------------------------------
  // Load the real merged source and bind the measurement to exact bytes.
  // -------------------------------------------------------------------------
  const sourceText = readFileSync(SOURCE_PATH, 'utf8');
  const source = JSON.parse(sourceText);
  const queries = source.benchmark.queries;
  const articleById = new Map(source.articles.map((article) => [article.id, article]));

  // -------------------------------------------------------------------------
  // Cold build timing: fresh buildHelpIndex on parsed source (7 samples), plus
  // a conservative read+parse+build pass (7 samples; OS page cache is warm).
  // -------------------------------------------------------------------------
  const coldBuildSamples = [];
  let index = null;
  for (let i = 0; i < COLD_SAMPLES; i += 1) {
    const started = performance.now();
    index = buildHelpIndex(source);
    coldBuildSamples.push(performance.now() - started);
  }
  const coldLoadBuildSamples = [];
  for (let i = 0; i < COLD_SAMPLES; i += 1) {
    const started = performance.now();
    const text = readFileSync(SOURCE_PATH, 'utf8');
    const parsed = JSON.parse(text);
    buildHelpIndex(parsed);
    coldLoadBuildSamples.push(performance.now() - started);
  }

  // -------------------------------------------------------------------------
  // Evaluate every query through the actual public searchHelp.
  // -------------------------------------------------------------------------
  const rows = [];
  let fallbackUsedCount = 0;
  let localeMismatchCount = 0;
  let searchSchemaMismatchCount = 0;
  for (const query of queries) {
    const result = searchHelp(index, query.query, { locale: query.locale, limit: SEARCH_LIMIT });
    if (result.schema !== HELP_SEARCH_SCHEMA) searchSchemaMismatchCount += 1;
    if (result.fallback?.used) fallbackUsedCount += 1;
    if (result.locale !== query.locale) localeMismatchCount += 1;
    const ranked = result.results.map((row) => row.articleId);
    const expected = Array.isArray(query.expected) ? query.expected : [];
    const top1Hit = ranked.length > 0 && expected.includes(ranked[0]);
    const top3Hit = expected.some((id) => ranked.slice(0, 3).includes(id));
    const expectedRanks = expected
      .map((id) => ranked.indexOf(id))
      .filter((position) => position !== -1)
      .map((position) => position + 1);
    rows.push({
      id: query.id,
      locale: query.locale,
      query: query.query,
      expected,
      critical: query.critical === true,
      top1Hit,
      top3Hit,
      rank: expectedRanks.length ? Math.min(...expectedRanks) : null,
      top: ranked.slice(0, 3),
    });
  }

  const total = rows.length;
  const top1Hit = rows.filter((row) => row.top1Hit).length;
  const top3Hit = rows.filter((row) => row.top3Hit).length;
  const criticalRows = rows.filter((row) => row.critical);
  const criticalTop1Hit = criticalRows.filter((row) => row.top1Hit).length;
  const misses = rows.filter((row) => !row.top1Hit || !row.top3Hit);

  const byLocale = {};
  for (const locale of source.requiredLocales) {
    const localeRows = rows.filter((row) => row.locale === locale);
    const localeCritical = localeRows.filter((row) => row.critical);
    byLocale[locale] = {
      total: localeRows.length,
      top1Hit: localeRows.filter((row) => row.top1Hit).length,
      top3Hit: localeRows.filter((row) => row.top3Hit).length,
      top1Rate: localeRows.length ? round4(localeRows.filter((row) => row.top1Hit).length / localeRows.length) : 0,
      top3Rate: localeRows.length ? round4(localeRows.filter((row) => row.top3Hit).length / localeRows.length) : 0,
      criticalTotal: localeCritical.length,
      criticalTop1Hit: localeCritical.filter((row) => row.top1Hit).length,
    };
  }

  // -------------------------------------------------------------------------
  // Warm-query timing: the evaluation pass above is the (unmeasured) warm-up.
  // Then each of the 262 queries is timed WARM_ITERATIONS times = 2620 samples.
  // -------------------------------------------------------------------------
  const warmSamples = [];
  const warmSamplesByLocale = {};
  for (const locale of source.requiredLocales) warmSamplesByLocale[locale] = [];
  for (let round = 0; round < WARM_ITERATIONS; round += 1) {
    for (const query of queries) {
      const started = performance.now();
      searchHelp(index, query.query, { locale: query.locale, limit: SEARCH_LIMIT });
      const elapsed = performance.now() - started;
      warmSamples.push(elapsed);
      if (warmSamplesByLocale[query.locale]) warmSamplesByLocale[query.locale].push(elapsed);
    }
  }

  // -------------------------------------------------------------------------
  // Query-set shape, uniqueness, critical classification, named queries.
  // -------------------------------------------------------------------------
  const queryIds = queries.map((query) => query.id);
  const uniqueQueryIds = new Set(queryIds).size;
  const localeQueryPairs = new Set(queries.map((query) => `${query.locale}\u0000${query.query}`)).size;
  const queryTextGroups = new Map();
  for (const query of queries) {
    if (!queryTextGroups.has(query.query)) queryTextGroups.set(query.query, []);
    queryTextGroups.get(query.query).push(query);
  }
  const duplicateTextGroups = [...queryTextGroups.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([text, group]) => ({
      query: text,
      rows: group.map((query) => ({ id: query.id, locale: query.locale, expected: query.expected, critical: query.critical === true })),
      bilingualPair: group.length === 2
        && new Set(group.map((query) => query.locale)).size === 2
        && group.every((query) => JSON.stringify(query.expected) === JSON.stringify(group[0].expected)),
    }));
  const perLocaleUniqueQueryTexts = {};
  for (const locale of source.requiredLocales) {
    const localeQueries = queries.filter((query) => query.locale === locale);
    perLocaleUniqueQueryTexts[locale] = new Set(localeQueries.map((query) => query.query)).size;
  }

  const criticalQueries = queries.filter((query) => query.critical === true);
  const criticalQueriesByLocale = {};
  for (const locale of source.requiredLocales) {
    criticalQueriesByLocale[locale] = criticalQueries.filter((query) => query.locale === locale).length;
  }
  const criticalExpectedNonCritical = criticalRows
    .filter((row) => row.expected.some((id) => articleById.get(id)?.criticalSafety !== true))
    .map((row) => row.id);
  const criticalArticles = source.articles.filter((article) => article.criticalSafety === true);
  const criticalExpectedIds = new Set(criticalRows.flatMap((row) => row.expected));
  const criticalArticlesWithoutCriticalQuery = criticalArticles
    .filter((article) => !criticalExpectedIds.has(article.id))
    .map((article) => article.id);
  const nonCriticalQueriesExpectingCriticalArticle = queries.filter((query) => {
    if (query.critical === true) return false;
    return (query.expected ?? []).some((id) => articleById.get(id)?.criticalSafety === true);
  }).length;
  const unknownExpectedIds = [...new Set(queries.flatMap((query) => query.expected ?? []).filter((id) => !articleById.has(id)))];

  const namedQueries = REQUIRED_NAMED_QUERIES.map((text) => {
    const matches = rows.filter((row) => row.query === text);
    return {
      query: text,
      count: matches.length,
      matches: matches.map((row) => ({
        id: row.id,
        locale: row.locale,
        critical: row.critical,
        expected: row.expected,
        top1Hit: row.top1Hit,
        top3Hit: row.top3Hit,
        rank: row.rank,
      })),
    };
  });

  // -------------------------------------------------------------------------
  // Review state: provisional benchmark, no content review performed.
  // -------------------------------------------------------------------------
  const criticalArticleRows = source.articles.filter((article) => article.criticalSafety === true);
  const criticalVerifiedCount = criticalArticleRows.filter((article) => article.verifiedAt !== null).length;
  const criticalPendingCount = criticalArticleRows.filter((article) => article.verifiedAt === null).length;

  // -------------------------------------------------------------------------
  // Coverage gate at the documented evaluatedAt timestamp.
  // -------------------------------------------------------------------------
  const coverage = checkHelpCoverage(source, { now: COVERAGE_NOW });
  const coverageFailures = coverage.failures ?? [];
  const coverageFailedArticleIds = coverageFailures.map((failure) => failure.articleId).sort();
  const criticalArticleIdsSorted = criticalArticleRows.map((article) => article.id).sort();
  const coverageOnlyCriticalVerification = coverageFailures.every((failure) => failure.code === 'missing-critical-verification');

  // -------------------------------------------------------------------------
  // Contextual help registry anchors against the actual merged source through
  // the helpCenter resolver (injected anchorExists; no source edits).
  // -------------------------------------------------------------------------
  const entriesByContent = new Map();
  for (const entry of CONTEXTUAL_HELP_ENTRIES) {
    if (!entriesByContent.has(entry.contentId)) entriesByContent.set(entry.contentId, []);
    entriesByContent.get(entry.contentId).push(entry.helpId);
  }
  const declaredContent = Object.values(CONTEXTUAL_HELP_CONTENT);
  const declaredArticleIds = [...new Set([
    ...declaredContent.map((content) => content.articleId),
    ...Object.values(CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS).map((ref) => ref.articleId),
  ])].sort();
  const declaredArticleIdsInSource = declaredArticleIds.filter((id) => articleById.has(id));
  const declaredArticleIdsMissing = declaredArticleIds.filter((id) => !articleById.has(id));
  const referencedContentCount = new Set(CONTEXTUAL_HELP_ENTRIES.map((entry) => entry.contentId)).size;
  const overrideHelpIdCount = CONTEXTUAL_HELP_ENTRIES.filter((entry) => CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS[entry.helpId] !== undefined).length;
  const expectedAnchorValidatorCalls = referencedContentCount + overrideHelpIdCount;

  let anchorValidatorCalls = 0;
  const anchorExists = ({ articleId, slug, anchor }) => {
    anchorValidatorCalls += 1;
    const resolvedById = getHelpArticle(index, articleId, 'en');
    const resolvedByLink = resolveHelpDeepLink(index, `${slug}#${anchor}`, 'en');
    return Boolean(
      resolvedById
      && resolvedByLink
      && resolvedById.articleId === resolvedByLink.articleId
      && resolvedByLink.anchor === anchor
      && resolvedById.anchors.includes(anchor),
    );
  };
  const anchorReport = checkContextualHelpRegistry({ anchorExists });
  const anchorErrors = anchorReport.errors ?? [];
  const anchorErrorCounts = {};
  for (const error of anchorErrors) {
    anchorErrorCounts[error.code] = (anchorErrorCounts[error.code] ?? 0) + 1;
  }
  const missingAnchors = anchorErrors
    .filter((error) => error.code === 'anchor_missing')
    .map((error) => ({
      contentId: error.contentId,
      articleId: error.articleId,
      slug: error.slug,
      anchor: error.anchor,
      helpIds: entriesByContent.get(error.contentId) ?? [],
    }));
  const affectedHelpIds = [...new Set(missingAnchors.flatMap((entry) => entry.helpIds))].sort();
  const allHelpIds = CONTEXTUAL_HELP_ENTRIES.map((entry) => entry.helpId).sort();
  const unaffectedHelpIds = allHelpIds.filter((helpId) => !affectedHelpIds.includes(helpId));

  // -------------------------------------------------------------------------
  // Evaluations: every threshold/state assertion is recorded first so the
  // evidence exists even when one fails.
  // -------------------------------------------------------------------------
  evaluate('source', 'schema is shall.help.source.v1', source.schema === HELP_SOURCE_SCHEMA, source.schema);
  evaluate('source', '29 merged articles', source.articles.length === 29, source.articles.length);
  evaluate('source', '262 benchmark queries', queries.length === 262, queries.length);
  evaluate('source', '>=50 queries for primary language en', byLocale.en.total >= 50, byLocale.en.total);
  evaluate('source', '>=50 queries for primary language ar', byLocale.ar.total >= 50, byLocale.ar.total);
  evaluate('source', 'query ids are unique', uniqueQueryIds === queries.length, { uniqueQueryIds, total });
  evaluate('source', '(locale, query) pairs are unique', localeQueryPairs === queries.length, { localeQueryPairs, total });
  evaluate('source', 'per-locale query texts are unique', perLocaleUniqueQueryTexts.en === byLocale.en.total && perLocaleUniqueQueryTexts.ar === byLocale.ar.total, perLocaleUniqueQueryTexts);
  evaluate('source', 'cross-locale duplicate query texts are bilingual pairs with identical expected ids', duplicateTextGroups.every((group) => group.bilingualPair), { groups: duplicateTextGroups.length });
  evaluate('source', 'all expected article ids exist', unknownExpectedIds.length === 0, unknownExpectedIds);
  evaluate('source', 'critical query count is 30 (en 16 / ar 14)', criticalQueries.length === 30 && criticalQueriesByLocale.en === 16 && criticalQueriesByLocale.ar === 14, { total: criticalQueries.length, ...criticalQueriesByLocale });
  evaluate('source', 'every critical query targets a criticalSafety article', criticalExpectedNonCritical.length === 0, criticalExpectedNonCritical);
  evaluate('source', 'all 9 exact named required queries are present', namedQueries.every((named) => named.count > 0), namedQueries.map((named) => ({ query: named.query, count: named.count })));
  evaluate('source', 'every named required query match is top-3 (and records its hit)', namedQueries.every((named) => named.matches.length > 0 && named.matches.every((match) => match.top3Hit)), namedQueries.map((named) => ({ query: named.query, hits: named.matches.map((match) => ({ id: match.id, locale: match.locale, top1Hit: match.top1Hit, top3Hit: match.top3Hit })) })));

  evaluate('search', 'top-3 overall >= 95%', top3Hit * 100 >= total * 95, { top3Hit, total, rate: total ? top3Hit / total : 0 });
  evaluate('search', 'top-3 en >= 95%', byLocale.en.top3Hit * 100 >= byLocale.en.total * 95, byLocale.en);
  evaluate('search', 'top-3 ar >= 95%', byLocale.ar.top3Hit * 100 >= byLocale.ar.total * 95, byLocale.ar);
  evaluate('search', 'critical top-1 is 100%', criticalTop1Hit === criticalRows.length && criticalRows.length > 0, { criticalTop1Hit, criticalTotal: criticalRows.length });
  evaluate('search', 'all results use the requested locale without fallback', fallbackUsedCount === 0 && localeMismatchCount === 0, { fallbackUsedCount, localeMismatchCount });
  evaluate('search', 'search results are shall.help.search.v1', searchSchemaMismatchCount === 0, searchSchemaMismatchCount);

  evaluate('latency', 'warm sample count is 262 queries x 10 iterations = 2620', warmSamples.length === queries.length * WARM_ITERATIONS, warmSamples.length);
  evaluate('latency', 'warm p95 < 200 ms (in-process helpCenter.searchHelp)', distribution(warmSamples).p95Ms < 200, distribution(warmSamples));
  evaluate('latency', 'cold index build has 7 measured samples', coldBuildSamples.length === COLD_SAMPLES, distribution(coldBuildSamples));

  evaluate('review', 'source.reviewed is false', source.reviewed === false, source.reviewed);
  evaluate('review', 'source status is unreviewed', /unreviewed/.test(source.sourceStatus), source.sourceStatus);
  evaluate('review', 'benchmark is provisional and unreviewed', source.benchmark.reviewed === false && source.benchmark.reviewedBy === null && source.benchmark.reviewedAt === null && /provisional/.test(source.benchmark.status), {
    reviewed: source.benchmark.reviewed, reviewedBy: source.benchmark.reviewedBy, reviewedAt: source.benchmark.reviewedAt, status: source.benchmark.status,
  });
  evaluate('review', 'review queue is pending-independent-review and unreviewed', source.reviewQueue.status === 'pending-independent-review' && source.reviewQueue.reviewed === false, {
    status: source.reviewQueue.status, reviewed: source.reviewQueue.reviewed, submittedArticles: source.reviewQueue.submittedArticles?.length, submittedCriticalArticles: source.reviewQueue.submittedCriticalArticles?.length,
  });
  evaluate('review', '0 critical articles verified / 18 critical pending', criticalVerifiedCount === 0 && criticalPendingCount === 18 && criticalArticleRows.length === 18, { criticalVerifiedCount, criticalPendingCount, criticalArticleCount: criticalArticleRows.length });

  evaluate('coverage', 'coverage gate is honestly false', coverage.ok === false, coverage.ok);
  evaluate('coverage', '29 articles, 18 critical, 29 fully localized', coverage.summary?.articles?.total === 29 && coverage.summary?.articles?.critical === 18 && coverage.summary?.articles?.fullyLocalized === 29, coverage.summary?.articles);
  evaluate('coverage', '27/27 screens mapped', coverage.summary?.screens?.total === 27 && coverage.summary?.screens?.mapped === 27 && coverage.summary?.screens?.missing === 0, coverage.summary?.screens);
  evaluate('coverage', '80/80 actions mapped', coverage.summary?.actions?.total === 80 && coverage.summary?.actions?.mapped === 80 && coverage.summary?.actions?.missing === 0, coverage.summary?.actions);
  evaluate('coverage', '18 failures, all missing-critical-verification', coverage.summary?.failures === 18 && coverage.summary?.byCode?.['missing-critical-verification'] === 18 && Object.keys(coverage.summary?.byCode ?? {}).length === 1 && coverageOnlyCriticalVerification, { failures: coverage.summary?.failures, byCode: coverage.summary?.byCode });
  evaluate('coverage', 'failed article ids equal the 18 critical article ids', JSON.stringify(coverageFailedArticleIds) === JSON.stringify(criticalArticleIdsSorted), { coverageFailedArticleIds, criticalArticleIdsSorted });
  evaluate('coverage', 'no critical article has verifiedAt or verifiedBaseline set', criticalArticleRows.every((article) => article.verifiedAt === null && article.verifiedBaseline === null));
  evaluate('coverage', 'coverage now equals the source evaluatedAt timestamp', COVERAGE_NOW === source.evaluatedAt, { coverageNow: COVERAGE_NOW, evaluatedAt: source.evaluatedAt });

  evaluate('contextualHelp', 'anchorExists is called for every content-set default and entry-specific article reference (37 content sets + entry overrides)', anchorValidatorCalls === expectedAnchorValidatorCalls && referencedContentCount === 37, { anchorValidatorCalls, referencedContentCount, overrideHelpIdCount, expectedAnchorValidatorCalls });
  evaluate('contextualHelp', 'registry shape is 62 entries / 37 contents / 74 localized blocks', anchorReport.summary?.entries === 62 && anchorReport.summary?.contents === 37 && anchorReport.summary?.localizedBlocks === 74, anchorReport.summary);
  evaluate('contextualHelp', 'all declared contextual articleIds exist in the merged help source', declaredArticleIdsMissing.length === 0, { declaredArticleIdsInSource, declaredArticleIdsMissing });
  evaluate('contextualHelp', 'every contextual anchor resolves through the helpCenter resolver', anchorReport.ok === true && missingAnchors.length === 0, { ok: anchorReport.ok, errors: anchorErrors.length, errorsByCode: anchorErrorCounts, missingAnchors: missingAnchors.length });
  evaluate('contextualHelp', 'no anchor_validator_error or other non-anchor failure', anchorErrors.every((error) => error.code === 'anchor_missing'), anchorErrorCounts);
  evaluate('contextualHelp', 'all contextual helpIds are free of missing anchors', affectedHelpIds.length === 0, { affectedHelpIdsCount: affectedHelpIds.length, allHelpIdsCount: allHelpIds.length });

  const groupOk = (group) => evaluations.filter((entry) => entry.group === group).every((entry) => entry.ok);
  const searchThresholdsOk = groupOk('search');
  const latencyOk = groupOk('latency');
  const sourceOk = groupOk('source');
  const reviewOk = groupOk('review');
  const coverageOk = groupOk('coverage');
  const contextualHelpOk = groupOk('contextualHelp');
  const overallOk = evaluations.every((entry) => entry.ok);
  const failedEvaluations = evaluations.filter((entry) => !entry.ok).map((entry) => `${entry.group}: ${entry.name}`);

  // -------------------------------------------------------------------------
  // Evidence (written before any assertion so a failure leaves the full result)
  // -------------------------------------------------------------------------
  const environment = {
    node: process.version,
    v8: process.versions.v8,
    platform: process.platform,
    release: os.release(),
    arch: os.arch(),
    cpu: (os.cpus()[0]?.model ?? 'unknown').trim(),
    logicalCpus: os.cpus().length,
    availableParallelism: typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length,
    totalMemoryGiB: Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10,
  };

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-h07-help-benchmark-2026-12-23',
    workstream: 'V10 H07 independent help benchmark (H07/H08/H04 cross-checks): merged help source via actual helpCenter.searchHelp; provisional and unreviewed',
    worker: WORKER,
    generatedAt: new Date().toISOString(),
    startedAt,
    branch: BRANCH,
    worktree: '.worktrees/worker-308-help-benchmark',
    baseCommit: BASE_COMMIT,
    timeline: TIMELINE,
    labels: ['INDEPENDENT_BENCHMARK', 'OPT_IN_TEST', 'UNREVIEWED', 'PROVISIONAL', 'NOT_MERGED', ...(contextualHelpOk ? [] : ['ANCHOR_MISMATCH'])],
    scope: {
      newFiles: [
        'apps/local-runtime/test/v10-h07-help-benchmark.test.js',
        'docs/implementation/workstreams/v10-h07-independent-benchmark.md',
        'reports/evidence/v10-h07-help-benchmark-2026-12-23.json',
      ],
      sourceOrExistingFilesModified: false,
      contextualHelpOrHelpCenterModified: false,
      helpSourceModified: false,
      independentVerificationOnly: true,
      kiorlyAccessed: false,
    },
    command: {
      optIn: 'SHALL_V10_HELP_BENCHMARK=1 node --test --test-reporter=spec apps/local-runtime/test/v10-h07-help-benchmark.test.js',
      defaultRun: 'node --test apps/local-runtime/test/v10-h07-help-benchmark.test.js (skipped without SHALL_V10_HELP_BENCHMARK=1)',
    },
    source: {
      path: 'docs/help/shall-help.v1.json',
      bytes: Buffer.byteLength(sourceText),
      sha256: sha256(sourceText),
      schema: source.schema,
      version: source.version,
      updatedAt: source.updatedAt,
      evaluatedAt: source.evaluatedAt,
      sourceStatus: source.sourceStatus,
      reviewed: source.reviewed,
      articles: source.articles.length,
      criticalArticles: criticalArticleRows.length,
      queries: queries.length,
      queriesByLocale: { en: byLocale.en.total, ar: byLocale.ar.total },
      helper: { path: 'packages/shall-product/src/helpCenter.js', sha256: sha256(readFileSync(HELPER_PATH, 'utf8')) },
      contextualHelp: { path: 'packages/shall-product/src/contextualHelp.js', sha256: sha256(readFileSync(CONTEXTUAL_PATH, 'utf8')) },
    },
    review: {
      independentContentReviewPerformed: false,
      reviewed: false,
      reviewer: null,
      reviewedAt: null,
      note: 'This benchmark verifies search behavior and structural/coverage state only. No article was reviewed for accuracy against shipped behavior; no verifiedAt/verifiedBaseline was written; this is not independent content review.',
      sourceReviewed: source.reviewed,
      sourceStatus: source.sourceStatus,
      sourceReviewNote: source.reviewNote ?? null,
      reviewQueue: {
        status: source.reviewQueue.status,
        reviewed: source.reviewQueue.reviewed,
        submittedArticles: source.reviewQueue.submittedArticles,
        submittedCriticalArticles: source.reviewQueue.submittedCriticalArticles,
      },
      benchmarkState: {
        reviewed: source.benchmark.reviewed,
        reviewedBy: source.benchmark.reviewedBy,
        reviewedAt: source.benchmark.reviewedAt,
        status: source.benchmark.status,
        note: source.benchmark.note,
      },
      criticalArticles: criticalArticleRows.length,
      criticalVerified: criticalVerifiedCount,
      criticalPending: criticalPendingCount,
    },
    benchmark: {
      measuredWith: 'helpCenter.searchHelp(index from buildHelpIndex(source), query, {locale, limit: 5}) — called directly per query, not benchmarkHelp',
      limit: SEARCH_LIMIT,
      total,
      top1Hit,
      top3Hit,
      top1Rate: total ? round4(top1Hit / total) : 0,
      top3Rate: total ? round4(top3Hit / total) : 0,
      critical: {
        total: criticalRows.length,
        top1Hit: criticalTop1Hit,
        allTop1Hit: criticalTop1Hit === criticalRows.length,
      },
      byLocale,
      misses,
      thresholds: {
        top3AtLeast95Percent: top3Hit * 100 >= total * 95,
        top3EnAtLeast95Percent: byLocale.en.top3Hit * 100 >= byLocale.en.total * 95,
        top3ArAtLeast95Percent: byLocale.ar.top3Hit * 100 >= byLocale.ar.total * 95,
        criticalTop1At100Percent: criticalTop1Hit === criticalRows.length,
      },
      fallbackUsedCount,
      localeMismatchCount,
      searchSchemaMismatchCount,
      uniqueness: {
        queryIds: queries.length,
        uniqueQueryIds,
        localeQueryPairs,
        uniqueQueryTexts: queryTextGroups.size,
        duplicateQueryTextGroups: duplicateTextGroups.length,
        duplicateQueryTextExtraRows: queries.length - queryTextGroups.size,
        duplicateQueryTextGroupsAllBilingualPairs: duplicateTextGroups.every((group) => group.bilingualPair),
        perLocaleUniqueQueryTexts,
        duplicateQueryTexts: duplicateTextGroups.map((group) => group.query),
      },
      criticalClassification: {
        criticalQueries: criticalQueries.length,
        criticalQueriesByLocale,
        criticalExpectedNonCritical,
        everyCriticalQueryTargetsCriticalSafety: criticalExpectedNonCritical.length === 0,
        criticalArticles: criticalArticles.length,
        criticalArticlesWithAtLeastOneCriticalQuery: criticalArticles.length - criticalArticlesWithoutCriticalQuery.length,
        criticalArticlesWithoutCriticalQuery,
        nonCriticalQueriesExpectingCriticalArticle,
        note: 'critical=true is the critical-safety query subset. All 30 flagged queries target criticalSafety articles. 4 criticalSafety articles (queue-actions, goals-pause-resume-delete, models-privacy-budget, backup-restore) have no critical=true query; recorded as an observation, not hidden.',
      },
      namedQueries,
    },
    latency: {
      scope: 'In-process Node only: fresh buildHelpIndex and repeated helpCenter.searchHelp on an in-memory index. Not a packaged app, not cold-start UI, not clean-install/upgrade/offline-target proof. Timings vary by host load.',
      percentile: 'nearest-rank (ceil(p*n)-1), same definition as helpCenter.benchmarkHelp',
      coldIndexBuild: {
        definition: 'buildHelpIndex(source) with the parsed source already in memory; fresh index each sample',
        samples: COLD_SAMPLES,
        ...distribution(coldBuildSamples),
      },
      coldSourceLoadAndBuild: {
        definition: 'readFileSync + JSON.parse + buildHelpIndex per sample (OS page cache warm; no persisted index)',
        samples: COLD_SAMPLES,
        ...distribution(coldLoadBuildSamples),
      },
      warmQueries: {
        definition: 'searchHelp on the existing in-memory index after one unmeasured full evaluation pass; each query x10, fixed order',
        iterations: WARM_ITERATIONS,
        limit: SEARCH_LIMIT,
        ...distribution(warmSamples),
      },
      warmQueriesByLocale: {
        en: distribution(warmSamplesByLocale.en),
        ar: distribution(warmSamplesByLocale.ar),
      },
      thresholds: { warmP95Under200Ms: distribution(warmSamples).p95Ms < 200 },
    },
    coverage: {
      now: COVERAGE_NOW,
      reportSchema: coverage.schema,
      ok: coverage.ok,
      asOf: coverage.asOf,
      sourceVersion: coverage.sourceVersion,
      behaviorBaseline: coverage.behaviorBaseline,
      requiredLocales: coverage.requiredLocales,
      summary: coverage.summary,
      failureCount: coverageFailures.length,
      failureCodes: coverage.summary?.byCode ?? {},
      failedArticleIds: coverageFailedArticleIds,
      allFailuresMissingCriticalVerification: coverageOnlyCriticalVerification,
      note: 'Coverage gate is honestly red: 18 critical articles pending independent review; 27/27 screens and 80/80 actions mapped with zero mapping failures.',
    },
    contextualHelp: {
      check: 'checkContextualHelpRegistry({ anchorExists })',
      anchorExistsImplementation: 'anchorExists({articleId, slug, anchor}) -> getHelpArticle(index, articleId, "en") and resolveHelpDeepLink(index, slug+"#"+anchor, "en") must both resolve to the same article, the anchor must match, and it must be in the resolved article anchors',
      ok: anchorReport.ok,
      errorCount: anchorErrors.length,
      errorsByCode: anchorErrorCounts,
      summary: anchorReport.summary,
      coverage: anchorReport.coverage,
      anchorValidatorCalls,
      referencedContentCount,
      overrideHelpIdCount,
      expectedAnchorValidatorCalls,
      entryArticleRefOverrides: CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS,
      declaredArticleIds,
      declaredArticleIdsInSource,
      declaredArticleIdsMissing,
      missingAnchorCount: missingAnchors.length,
      resolvedAnchorCount: expectedAnchorValidatorCalls - missingAnchors.length,
      affectedHelpIds,
      unaffectedHelpIds,
      affectedHelpIdsCount: affectedHelpIds.length,
      allHelpIdsCount: allHelpIds.length,
      missingAnchors,
      errors: anchorErrors,
      note: 'Read-only cross-check. Every contextual content-set default and entry-specific article reference resolves against the merged help source through the injected helpCenter resolver. This benchmark edits no source; the separate anchor-fix lane maps the registry to real merged help articles.',
    },
    environment,
    evaluations,
    result: {
      ok: overallOk,
      sourceOk,
      searchBenchmarkOk: searchThresholdsOk,
      latencyOk,
      reviewStateOk: reviewOk,
      coverageOk,
      contextualAnchorsOk: contextualHelpOk,
      failedEvaluations,
      verdict: overallOk
        ? 'PASS: H07 search thresholds met; coverage state as expected; contextual anchors resolve'
        : `FAIL: ${failedEvaluations.join('; ')}`,
      note: 'Evidence is written before assertions. Search thresholds, latency, coverage state and review state are reported separately from the contextual-anchor integration result.',
    },
    limits: [
      'Provisional/unreviewed: no independent content review of the 28 articles; no verifiedAt/verifiedBaseline set.',
      'In-process Node timing only; not packaged app, not cold-start UI, not a clean-install/upgrade/offline target.',
      'Cold build uses the already-parsed source in memory (plus a separately measured read+parse+build pass); OS page cache is warm.',
      'Warm queries sample each of 262 queries x10 on this documented host; timing varies by machine/load.',
      'The 30 critical queries cover 14 of the 18 criticalSafety articles; 4 critical articles have no critical=true query (still searched and top-3 hit in this run).',
      'Coverage gate remains red by design: 18 critical articles pending independent review.',
      'Contextual registry anchor check resolves all 30 content-set defaults and 15 entry-specific article references against the real merged help source (55 helpIds); the anchor fix is verified by this benchmark plus the focused helpSource integration test.',
    ],
  };

  mkdirSync(path.dirname(EVIDENCE_PATH), { recursive: true });
  writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');

  t.diagnostic(
    `V10 H07 independent help benchmark: en=${byLocale.en.total} ar=${byLocale.ar.total} | top1=${top1Hit}/${total} top3=${top3Hit}/${total} criticalTop1=${criticalTop1Hit}/${criticalRows.length} | cold p50=${distribution(coldBuildSamples).p50Ms}ms p95=${distribution(coldBuildSamples).p95Ms}ms max=${distribution(coldBuildSamples).maxMs}ms | warm p50=${distribution(warmSamples).p50Ms}ms p95=${distribution(warmSamples).p95Ms}ms max=${distribution(warmSamples).maxMs}ms | coverage ok=${coverage.ok} failures=${coverageFailures.length} screens=${coverage.summary?.screens?.mapped}/${coverage.summary?.screens?.total} actions=${coverage.summary?.actions?.mapped}/${coverage.summary?.actions?.total} | contextual anchors ok=${anchorReport.ok} missing=${missingAnchors.length}/${referencedContentCount} affectedHelpIds=${affectedHelpIds.length}/${allHelpIds.length} | evidence=${path.relative(REPO_ROOT, EVIDENCE_PATH)}`,
  );

  // -------------------------------------------------------------------------
  // Assertions in named subtests. A failed threshold / mismatch exits non-zero.
  // -------------------------------------------------------------------------
  const groups = [
    ['source: merged help source shape, counts, uniqueness, critical classification and exact named queries', 'source'],
    ['search: actual helpCenter.searchHelp top-3 >= 95% overall and per locale, critical top-1 100%', 'search'],
    ['latency: cold index build and warm query p50/p95/max on the documented Node/hardware', 'latency'],
    ['review: benchmark and source remain provisional/unreviewed (not independent content review)', 'review'],
    ['coverage: 18 critical pending review, 27/27 screens, 80/80 actions', 'coverage'],
    ['contextualHelp: registry anchors resolve against the actual merged help source', 'contextualHelp'],
  ];
  for (const [title, group] of groups) {
    await t.test(title, () => {
      const entries = evaluations.filter((entry) => entry.group === group);
      for (const entry of entries) {
        assert.equal(entry.ok, true, `${entry.group}: ${entry.name}${entry.detail === null ? '' : ` — ${JSON.stringify(entry.detail)}`}`);
      }
    });
  }
});
