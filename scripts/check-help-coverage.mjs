#!/usr/bin/env node
// V10 H08 (SW-347) — the CI help coverage gate.
//
// Reads the versioned help source (docs/help/shall-help.v1.json by default)
// and runs the real product code against it:
//   - helpCenter.checkHelpCoverage  — screen/action mappings, anchors, locales,
//                                     critical-instruction verification
//   - helpBundle build + strict validateHelpBundle — hash integrity, deep
//                                     links, locales, coverage + review gates
//   - helpQuality.auditHelpQuality — content, structure, RTL, links, benchmark
//   - helpStaticRenderer static export + verify — renderable anchors/pages
//
// This is a release gate, not a report-only script. It never weakens the
// review policy: the default run exits non-zero while critical instructions
// are unverified/unreviewed or the benchmark is unreviewed. `--structural-only`
// is an explicitly NON-RELEASE progress check whose exit code ignores only
// review-gate findings; releaseReady is still computed from every strict check.
//
// Usage:
//   node scripts/check-help-coverage.mjs [--now <ISO date/time>]
//        [--report <reports/relative-path.json>] [--source <fixture path>]
//        [--structural-only] [--help]
//
// Exit codes: 0 gate passed (strict: releaseReady; structural-only: structural
// checks only, NOT release), 1 gate failed / source unreadable / source
// corrupt, 2 invalid arguments (nothing is evaluated or written).
//
// The rule is generic and pure code: no network, no external services, no
// timers, no environment-dependent defaults other than the CI clock (pin it
// with --now for byte-identical output). The source is never modified.

import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { checkHelpCoverage, HELP_SOURCE_SCHEMA } from '../packages/shall-product/src/helpCenter.js';
import { auditHelpQuality } from '../packages/shall-product/src/helpQuality.js';
import {
  buildHelpBundle, helpSourceHash, validateHelpBundle,
} from '../packages/shall-product/src/helpBundle.js';
import {
  renderHelpStaticSite, verifyHelpStaticExport,
} from '../packages/shall-product/src/helpStaticRenderer.js';

export const HELP_GATE_SCHEMA = 'shall.help.coverage-gate.v1';
export const HELP_GATE_VERSION = 1;
export const HELP_SOURCE_RELATIVE_PATH = 'docs/help/shall-help.v1.json';
export const HELP_REPORT_ROOT = 'reports/';
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Findings that state "independent review/verification is still pending" (or
// that an already-recorded verification is stale and must be redone). These
// are the ONLY findings that `--structural-only` may exclude from its exit
// status; they are always still reported, and never make releaseReady true.
export const HELP_REVIEW_GATE_CODES = Object.freeze([
  'source-unreviewed',
  'critical-unreviewed',
  'benchmark-unreviewed',
  'missing-critical-verification',
  'critical-review-missing',
  'stale-critical-instruction',
  'missing-behavior-baseline',
]);
const REVIEW_GATE_CODES = new Set(HELP_REVIEW_GATE_CODES);

export const HELP_GATE_LIMITS = Object.freeze([
  'This gate verifies source-level help coverage, anchors, locales, bundle/static integrity and the in-process benchmark from docs/help/shall-help.v1.json. It does not prove packaged/offline installation, rendered UI wiring, screen-reader behavior, live runtime routes or cold-start latency.',
  'A passing synthetic fixture proves only that the gate can go green when its inputs are fully reviewed/mapped; it is not evidence that the real help source is reviewed.',
  'The default (release) mode never bypasses independent review: unreviewed critical instructions, unreviewed benchmark queries and pending translations/mappings fail the gate.',
  '--structural-only is an explicit non-release progress check: its exit code ignores review-gate findings only. releaseReady is still computed from the strict checks and stays false while review is pending; the summary labels the run STRUCTURAL-ONLY.',
  'now is injected into the audit/staleness checks (--now or the current clock); the source evaluatedAt is never used as a substitute clock.',
  'The report lists each check\'s own failures. The same underlying gap can appear in more than one check (coverage, bundle and quality all report missing critical verification), so counts are per-check and not deduplicated.',
]);

const USAGE = [
  'Usage: node scripts/check-help-coverage.mjs [options]',
  '',
  'V10 H08 help coverage gate (strict release gate by default).',
  '',
  'Options:',
  '  --now <ISO date/time>   inject the audit clock (deterministic runs)',
  '  --report <path.json>    write JSON evidence to a repository-relative path under reports/',
  '  --source <path>         read another help source (fixture tests); the same strict gate runs',
  '  --structural-only       NON-RELEASE progress check; review-gate findings stay visible but do not set the exit code',
  '  --help, -h              show this help and exit 0',
  '',
  'Exit codes: 0 gate passed (structural-only: structural checks only, NOT release), 1 gate failed, 2 invalid arguments.',
].join('\n');

class UsageError extends Error {}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asString = (value) => (typeof value === 'string' ? value : '');
const oneLine = (value) => asString(value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const truncate = (value, max = 400) => {
  const text = oneLine(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

const ISO_CLOCK_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}))?$/;

function isIsoClock(value) {
  return typeof value === 'string' && ISO_CLOCK_RE.test(value) && Number.isFinite(Date.parse(value));
}

function numericOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function sortedCounts(counts) {
  const out = {};
  if (!isRecord(counts)) return out;
  for (const key of Object.keys(counts).sort()) {
    const value = counts[key];
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  return out;
}

function countByCode(entries) {
  const counts = {};
  for (const entry of Array.isArray(entries) ? entries : []) {
    const code = isRecord(entry) && typeof entry.code === 'string' && entry.code ? entry.code : 'unknown';
    counts[code] = (counts[code] ?? 0) + 1;
  }
  return sortedCounts(counts);
}

function loadSourceMetadata(source) {
  if (!isRecord(source)) return null;
  return {
    schema: typeof source.schema === 'string' ? source.schema : null,
    version: typeof source.version === 'string' ? source.version : null,
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : null,
    evaluatedAt: typeof source.evaluatedAt === 'string' ? source.evaluatedAt : null,
    sourceStatus: typeof source.sourceStatus === 'string' ? source.sourceStatus : null,
    reviewed: source.reviewed === true,
    articles: Array.isArray(source.articles) ? source.articles.length : null,
    criticalArticles: Array.isArray(source.articles)
      ? source.articles.filter((article) => isRecord(article) && article.criticalSafety === true).length
      : null,
    benchmarkReviewed: isRecord(source.benchmark) && source.benchmark.reviewed === true,
  };
}

function parseArgs(argv) {
  const options = {
    source: HELP_SOURCE_RELATIVE_PATH,
    report: null,
    now: null,
    structuralOnly: false,
    help: false,
  };
  const seen = new Set();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (arg === '--structural-only') {
      if (seen.has(arg)) throw new UsageError('duplicate option --structural-only');
      seen.add(arg);
      options.structuralOnly = true;
      continue;
    }
    if (arg !== '--source' && arg !== '--report' && arg !== '--now') {
      throw new UsageError(`unknown argument ${JSON.stringify(arg)}`);
    }
    if (seen.has(arg)) throw new UsageError(`duplicate option ${arg}`);
    seen.add(arg);
    if (index + 1 >= argv.length) throw new UsageError(`missing value for ${arg}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new UsageError(`missing value for ${arg}`);
    index += 1;
    if (arg === '--source') {
      if (value.includes('\u0000')) throw new UsageError('--source contains a NUL byte');
      options.source = value;
    } else if (arg === '--report') {
      options.report = value;
    } else {
      if (!isIsoClock(value)) throw new UsageError('--now must be an ISO date or ISO date-time with timezone, e.g. 2026-12-23T00:00:00Z');
      options.now = value;
    }
  }
  return options;
}

// --report is the only write this script performs. Restrict it to a fresh,
// repository-relative .json path under reports/: no absolute paths, no `..`,
// no traversal through symlinks, no overwriting directories or the help source.
function resolveSafeReportPath(input, sourceAbs) {
  if (typeof input !== 'string' || !input || input.length > 512) {
    throw new UsageError('--report must be a non-empty relative .json path under reports/');
  }
  if (/[\u0000-\u001f\u007f]/.test(input)) throw new UsageError('--report contains control characters');
  if (input.includes('\\')) throw new UsageError('--report must use forward slashes');
  if (isAbsolute(input) || /^[A-Za-z]:/.test(input) || input.startsWith('~')) {
    throw new UsageError('--report must be a repository-relative path under reports/, not an absolute path');
  }
  const segments = input.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new UsageError('--report must not contain empty, `.` or `..` path segments');
  }
  if (!input.endsWith('.json')) throw new UsageError('--report must end in .json');

  const abs = resolve(REPO_ROOT, input);
  const rel = relative(REPO_ROOT, abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new UsageError('--report must stay inside the repository reports/ directory');
  }
  const relPosix = rel.split(sep).join('/');
  if (!relPosix.startsWith(HELP_REPORT_ROOT)) {
    throw new UsageError('--report must be a repository-relative path under reports/');
  }
  if (abs === sourceAbs) throw new UsageError('--report must not overwrite the help source');

  // Refuse symlinked directories/files anywhere between the repo root and the
  // report file so a reports/** path cannot resolve outside the repository.
  let cursor = REPO_ROOT;
  const directorySegments = relPosix.split('/').slice(0, -1);
  for (const segment of directorySegments) {
    cursor = join(cursor, segment);
    if (!existsSync(cursor)) break;
    const stat = lstatSync(cursor);
    if (stat.isSymbolicLink()) throw new UsageError(`--report path traverses a symlink (${relPosix})`);
    if (!stat.isDirectory()) throw new UsageError(`--report parent is not a directory (${relPosix})`);
  }
  if (existsSync(abs)) {
    const stat = lstatSync(abs);
    if (stat.isSymbolicLink()) throw new UsageError(`--report refuses to overwrite a symlink (${relPosix})`);
    if (!stat.isFile()) throw new UsageError(`--report target is not a regular file (${relPosix})`);
  }
  if (abs === sourceAbs) throw new UsageError('--report must not overwrite the help source');
  return { rel: relPosix, abs };
}

function sourceDisplayPath(sourceAbs) {
  const rel = relative(REPO_ROOT, sourceAbs);
  if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return rel.split(sep).join('/');
  return sourceAbs;
}

function errorInfo(error) {
  return {
    code: typeof error?.code === 'string' && error.code ? error.code : (typeof error?.name === 'string' ? error.name : 'error'),
    message: truncate(error?.message ?? 'unknown error', 300),
  };
}

function baseReport({ mode, now, nowSource, sourceAbs, reportRel }) {
  return {
    schema: HELP_GATE_SCHEMA,
    version: HELP_GATE_VERSION,
    mode,
    now,
    nowSource,
    source: {
      path: sourceDisplayPath(sourceAbs),
      sha256: null,
      bytes: null,
      schema: null,
      version: null,
      updatedAt: null,
      evaluatedAt: null,
      sourceStatus: null,
      reviewed: false,
      articles: null,
      criticalArticles: null,
      benchmarkReviewed: false,
      canonicalHash: null,
    },
    report: reportRel ? { path: reportRel } : null,
    ok: false,
    gatePassed: false,
    releaseReady: false,
    structuralOk: false,
    exitCode: 1,
    error: null,
    checks: {
      bundle: { status: 'not-run', ok: false },
      coverage: { status: 'not-run', ok: false },
      quality: { status: 'not-run', ok: false },
      static: { status: 'not-run', ok: false },
    },
    summary: {
      articles: null,
      screens: null,
      actions: null,
      locales: { declared: [], required: [] },
      errorCodes: null,
      flags: null,
      review: null,
      benchmark: null,
    },
    blocking: {
      structural: { count: 0, byCode: {} },
      reviewGate: { count: 0, byCode: {} },
      note: 'Counts aggregate failures emitted independently by helpCoverage, helpBundle and helpQuality; the same underlying gap can appear in more than one check (not deduplicated).',
    },
    blockers: [],
    limits: [...HELP_GATE_LIMITS],
  };
}

function sourceErrorReport(base, code, message) {
  base.error = { code, message };
  base.blocking.structural = { count: 1, byCode: { [code]: 1 } };
  base.blockers = [{ gate: 'source', code, reviewGate: false, message }];
  return base;
}

function normalizeBlocker(gate, failure) {
  const record = isRecord(failure) ? failure : {};
  const code = typeof record.code === 'string' && record.code ? record.code : 'unknown';
  const blocker = { gate, code, reviewGate: REVIEW_GATE_CODES.has(code) };
  if (typeof record.dimension === 'string' && record.dimension) blocker.dimension = record.dimension;
  if (typeof record.severity === 'string' && record.severity) blocker.severity = record.severity;
  if (record.critical === true) blocker.critical = true;
  if (typeof record.articleId === 'string' && record.articleId) blocker.articleId = record.articleId;
  if (typeof record.locale === 'string' && record.locale) blocker.locale = record.locale;
  if (typeof record.reason === 'string' && record.reason) blocker.reason = record.reason;
  if (typeof record.message === 'string' && record.message) blocker.message = truncate(record.message, 240);
  if (typeof record.kind === 'string' && record.kind) blocker.kind = record.kind;
  if (typeof record.gate === 'string' && record.gate) blocker.sourceGate = record.gate;
  return blocker;
}

function summarizeBlockers(blockers) {
  const structural = { count: 0, byCode: {} };
  const reviewGate = { count: 0, byCode: {} };
  for (const blocker of blockers) {
    const bucket = blocker.reviewGate ? reviewGate : structural;
    bucket.count += 1;
    bucket.byCode[blocker.code] = (bucket.byCode[blocker.code] ?? 0) + 1;
  }
  structural.byCode = sortedCounts(structural.byCode);
  reviewGate.byCode = sortedCounts(reviewGate.byCode);
  return { structural, reviewGate };
}

function evaluateHelpGate({ sourceAbs, now, nowSource, mode, reportRel }) {
  const base = baseReport({ mode, now, nowSource, sourceAbs, reportRel });

  let raw;
  try {
    raw = readFileSync(sourceAbs);
  } catch (error) {
    const code = error?.code === 'ENOENT' ? 'source-missing' : 'source-unreadable';
    return sourceErrorReport(base, code, `help source could not be read (${code === 'source-missing' ? 'file not found' : (error?.code ?? 'read error')}): ${base.source.path}`);
  }
  base.source.bytes = raw.length;
  base.source.sha256 = createHash('sha256').update(raw).digest('hex');

  let source;
  try {
    source = JSON.parse(raw.toString('utf8'));
  } catch {
    return sourceErrorReport(base, 'source-invalid-json', `help source is not valid JSON: ${base.source.path}`);
  }
  if (!isRecord(source) || !Array.isArray(source.articles)) {
    return sourceErrorReport(base, 'source-invalid-shape', 'help source must be a JSON object with an articles array');
  }
  const metadata = loadSourceMetadata(source);
  Object.assign(base.source, metadata);
  try {
    base.source.canonicalHash = helpSourceHash(source);
  } catch {
    base.source.canonicalHash = null;
  }

  const blockers = [];
  const sourceIssues = [];
  if (source.schema !== HELP_SOURCE_SCHEMA) {
    sourceIssues.push({
      code: 'source-schema-mismatch',
      message: `help source schema must be ${HELP_SOURCE_SCHEMA} (got ${JSON.stringify(source.schema ?? null)})`,
    });
  }
  for (const issue of sourceIssues) {
    blockers.push({ gate: 'source', code: issue.code, reviewGate: false, message: issue.message });
  }

  let coverageReport = null;
  try {
    coverageReport = checkHelpCoverage(source, { now });
    base.checks.coverage = {
      status: coverageReport.ok === true ? 'pass' : 'fail',
      ok: coverageReport.ok === true,
      failures: coverageReport.summary?.failures ?? null,
      byCode: sortedCounts(coverageReport.summary?.byCode),
      articles: coverageReport.summary?.articles ?? null,
      screens: coverageReport.summary?.screens ?? null,
      actions: coverageReport.summary?.actions ?? null,
      asOf: coverageReport.asOf ?? now,
      sourceVersion: coverageReport.sourceVersion ?? null,
    };
    for (const failure of Array.isArray(coverageReport.failures) ? coverageReport.failures : []) {
      blockers.push(normalizeBlocker('coverage', failure));
    }
  } catch (error) {
    base.checks.coverage = { status: 'error', ok: false, error: errorInfo(error) };
    blockers.push({ gate: 'coverage', code: 'check-error', reviewGate: false, message: base.checks.coverage.error.message });
  }

  let qualityReport = null;
  try {
    qualityReport = auditHelpQuality(source, { now });
    const benchmark = qualityReport.benchmark ?? {};
    base.checks.quality = {
      status: qualityReport.ok === true ? 'pass' : 'fail',
      ok: qualityReport.ok === true,
      findings: qualityReport.summary?.findings ?? null,
      criticalFindings: qualityReport.summary?.criticalFindings ?? null,
      byCode: sortedCounts(qualityReport.summary?.byCode),
      byDimension: sortedCounts(qualityReport.summary?.byDimension),
      articles: qualityReport.summary?.articles ?? null,
      missingTranslations: qualityReport.summary?.missingTranslations ?? null,
      interactiveEntries: qualityReport.summary?.interactiveEntries ?? null,
      benchmark: {
        ok: benchmark.ok === true,
        reviewed: benchmark.reviewed === true,
        reviewer: typeof benchmark.reviewer === 'string' ? benchmark.reviewer : null,
        reviewedAt: typeof benchmark.reviewedAt === 'string' ? benchmark.reviewedAt : null,
        total: numericOrNull(benchmark.total),
        evaluated: numericOrNull(benchmark.evaluated),
        top1Hit: numericOrNull(benchmark.top1Hit),
        top3Hit: numericOrNull(benchmark.top3Hit),
        top1Rate: numericOrNull(benchmark.top1Rate),
        top3Rate: numericOrNull(benchmark.top3Rate),
        thresholds: isRecord(benchmark.thresholds) ? benchmark.thresholds : null,
        critical: isRecord(benchmark.critical) ? {
          total: numericOrNull(benchmark.critical.total),
          evaluated: numericOrNull(benchmark.critical.evaluated),
          top1Hit: numericOrNull(benchmark.critical.top1Hit),
          allTop1Hit: benchmark.critical.allTop1Hit === true,
        } : null,
        coverage: isRecord(benchmark.coverage) ? benchmark.coverage : null,
      },
      asOf: qualityReport.asOf ?? now,
      sourceVersion: qualityReport.sourceVersion ?? null,
    };
    for (const finding of Array.isArray(qualityReport.findings) ? qualityReport.findings : []) {
      blockers.push(normalizeBlocker('quality', finding));
    }
  } catch (error) {
    base.checks.quality = { status: 'error', ok: false, error: errorInfo(error) };
    blockers.push({ gate: 'quality', code: 'check-error', reviewGate: false, message: base.checks.quality.error.message });
  }

  try {
    const bundle = buildHelpBundle(source, { now });
    const validation = validateHelpBundle(bundle, { source, requireCoverage: true, requireReviewed: true });
    base.checks.bundle = {
      status: validation.ok === true ? 'pass' : 'fail',
      ok: validation.ok === true,
      strict: true,
      failures: validation.summary?.failures ?? null,
      warnings: validation.summary?.warnings ?? null,
      byCode: sortedCounts(validation.summary?.byCode),
      warningsByCode: countByCode(validation.warnings),
      criticalUnreviewed: validation.summary?.criticalUnreviewed ?? null,
      coverageOk: validation.coverageOk === true,
      reviewReady: validation.reviewReady === true,
      releaseReady: validation.releaseReady === true,
      exportDigest: validation.exportDigest ?? null,
      sourceVersion: validation.sourceVersion ?? null,
      sourceHash: bundle.generatedFrom?.sourceHash ?? null,
      contentStats: bundle.manifest?.contentStats ?? null,
    };
    for (const failure of Array.isArray(validation.failures) ? validation.failures : []) {
      blockers.push(normalizeBlocker('bundle', failure));
    }
  } catch (error) {
    base.checks.bundle = { status: 'error', ok: false, error: errorInfo(error) };
    blockers.push({ gate: 'bundle', code: 'check-error', reviewGate: false, message: base.checks.bundle.error.message });
  }

  try {
    const rendered = renderHelpStaticSite(source, {});
    const verified = verifyHelpStaticExport(rendered);
    base.checks.static = {
      status: verified.ok === true ? 'pass' : 'fail',
      ok: verified.ok === true,
      locales: Array.isArray(rendered.locales) ? rendered.locales : [],
      files: Array.isArray(rendered.files) ? rendered.files.length : null,
      htmlFiles: verified.summary?.htmlFiles ?? null,
      failures: verified.summary?.failures ?? null,
      warnings: verified.summary?.warnings ?? null,
      byCode: sortedCounts(verified.summary?.byCode),
      manifestDigest: rendered.manifest?.bundleExportDigest ?? null,
    };
    for (const failure of Array.isArray(verified.failures) ? verified.failures : []) {
      blockers.push(normalizeBlocker('static', failure));
    }
  } catch (error) {
    base.checks.static = { status: 'error', ok: false, error: errorInfo(error) };
    blockers.push({ gate: 'static', code: 'check-error', reviewGate: false, message: base.checks.static.error.message });
  }

  base.blockers = blockers;
  const blocking = summarizeBlockers(blockers);
  base.blocking = {
    ...blocking,
    note: base.blocking.note,
  };

  const checkNames = ['bundle', 'coverage', 'quality', 'static'];
  const releaseReady = sourceIssues.length === 0 && checkNames.every((name) => base.checks[name]?.status === 'pass');
  const structuralOk = blocking.structural.count === 0;
  const gatePassed = mode === 'release' ? releaseReady : structuralOk;

  base.releaseReady = releaseReady;
  base.structuralOk = structuralOk;
  base.gatePassed = gatePassed;
  base.ok = gatePassed;
  base.exitCode = gatePassed ? 0 : 1;

  const coverageSummary = coverageReport?.summary;
  const qualitySummary = qualityReport?.summary;
  const benchmark = base.checks.quality?.benchmark ?? null;
  base.summary = {
    articles: qualitySummary?.articles ?? null,
    screens: coverageSummary?.screens ?? null,
    actions: coverageSummary?.actions ?? null,
    locales: {
      declared: Array.isArray(source.locales) ? source.locales : [],
      required: Array.isArray(source.requiredLocales) ? source.requiredLocales : [],
    },
    errorCodes: coverageSummary?.errorCodes ?? null,
    flags: coverageSummary?.flags ?? null,
    review: {
      sourceReviewed: source.reviewed === true,
      benchmarkReviewed: source.benchmark?.reviewed === true,
      criticalArticles: qualitySummary?.articles?.critical ?? null,
      criticalWithIndependentReview: qualitySummary?.articles?.criticalWithIndependentReview ?? null,
      criticalUnverified: coverageSummary?.byCode?.['missing-critical-verification'] ?? null,
    },
    benchmark: benchmark ? {
      total: benchmark.total,
      top1Rate: benchmark.top1Rate,
      top3Rate: benchmark.top3Rate,
      criticalTotal: benchmark.critical?.total ?? null,
      criticalTop1Hit: benchmark.critical?.top1Hit ?? null,
      reviewed: benchmark.reviewed,
    } : null,
  };
  return base;
}

const formatCodes = (counts) => {
  const keys = Object.keys(counts ?? {});
  if (keys.length === 0) return 'none';
  return keys.map((key) => `${key}×${counts[key]}`).join(', ');
};
const rate = (value) => (typeof value === 'number' && Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : 'n/a');

function formatSummary(report, reportRel) {
  const lines = [];
  lines.push(`help coverage gate — V10 H08 — ${report.mode === 'release' ? 'RELEASE gate (strict, default)' : 'STRUCTURAL-ONLY (NON-RELEASE)'}`);
  const s = report.source ?? {};
  lines.push(`source: ${s.path}${s.version ? ` v${s.version}` : ''}${s.sha256 ? ` sha256=${s.sha256.slice(0, 16)}…` : ''} asOf=${report.now} (${report.nowSource})`);
  if (report.error) lines.push(`source error: ${report.error.code}: ${report.error.message}`);

  const checks = report.checks ?? {};
  const bundle = checks.bundle;
  if (bundle?.status === 'not-run') lines.push('bundle: not run');
  else if (bundle?.status === 'error') lines.push(`bundle: ERROR ${bundle.error.code}: ${bundle.error.message}`);
  else if (bundle) {
    lines.push(`bundle: ${bundle.ok ? 'PASS' : 'FAIL'} (strict) — failures=${bundle.failures} warnings=${bundle.warnings} coverageOk=${bundle.coverageOk} reviewReady=${bundle.reviewReady} criticalUnreviewed=${bundle.criticalUnreviewed} codes=${formatCodes(bundle.byCode)}`);
  }

  const coverage = checks.coverage;
  if (coverage?.status === 'not-run') lines.push('coverage: not run');
  else if (coverage?.status === 'error') lines.push(`coverage: ERROR ${coverage.error.code}: ${coverage.error.message}`);
  else if (coverage) {
    const sm = coverage;
    lines.push(`coverage: ${coverage.ok ? 'PASS' : 'FAIL'} — failures=${sm.failures} screens=${sm.screens?.mapped}/${sm.screens?.total} actions=${sm.actions?.mapped}/${sm.actions?.total} locales=${(report.summary.locales?.required ?? []).join(',') || 'none'} codes=${formatCodes(sm.byCode)}`);
  }

  const quality = checks.quality;
  if (quality?.status === 'not-run') lines.push('quality: not run');
  else if (quality?.status === 'error') lines.push(`quality: ERROR ${quality.error.code}: ${quality.error.message}`);
  else if (quality) {
    const b = quality.benchmark ?? {};
    const a = quality.articles ?? {};
    lines.push(`quality: ${quality.ok ? 'PASS' : 'FAIL'} — findings=${quality.findings} criticalFindings=${quality.criticalFindings} codes=${formatCodes(quality.byCode)} articles=${a.total} critical=${a.critical} independentReview=${a.criticalWithIndependentReview}/${a.critical} localized=${a.fullyLocalized} missingTranslations=${quality.missingTranslations}`);
    lines.push(`benchmark: ${b.ok ? 'PASS' : 'FAIL'} — ${b.total} queries top1=${rate(b.top1Rate)} top3=${rate(b.top3Rate)} critical-top1=${b.critical?.top1Hit}/${b.critical?.total} reviewed=${b.reviewed}`);
  }

  const staticCheck = checks.static;
  if (staticCheck?.status === 'not-run') lines.push('static export: not run');
  else if (staticCheck?.status === 'error') lines.push(`static export: ERROR ${staticCheck.error.code}: ${staticCheck.error.message}`);
  else if (staticCheck) {
    lines.push(`static export: ${staticCheck.ok ? 'PASS' : 'FAIL'} — locales=${(staticCheck.locales ?? []).join(',')} pages=${staticCheck.htmlFiles} files=${staticCheck.files} failures=${staticCheck.failures} warnings=${staticCheck.warnings}`);
  }

  const structural = report.blocking?.structural ?? { count: 0, byCode: {} };
  const reviewGate = report.blocking?.reviewGate ?? { count: 0, byCode: {} };
  if (report.error) {
    lines.push(`RESULT: FAIL (exit ${report.exitCode}) — ${report.error.code}: ${report.error.message}`);
  } else if (report.mode === 'release') {
    if (report.releaseReady) {
      lines.push('RESULT: PASS (exit 0) — release gate GREEN (coverage, anchors, locales, bundle, benchmark and independent review checks passed).');
    } else {
      const review = report.summary?.review ?? {};
      lines.push(`RESULT: FAIL (exit ${report.exitCode}) — release gate RED: structural blockers=${structural.count}; review-gate findings=${reviewGate.count} across checks (not deduplicated); critical independent review=${review.criticalWithIndependentReview}/${review.criticalArticles}; benchmark reviewed=${review.benchmarkReviewed}; codes=${formatCodes(report.blocking?.reviewGate?.byCode)}`);
    }
  } else if (report.releaseReady) {
    lines.push(`RESULT: STRUCTURAL PASS (exit ${report.exitCode}) — all strict checks also passed; releaseReady=true. This run was labelled structural-only; the default release command is the CI gate.`);
  } else if (report.structuralOk) {
    const review = report.summary?.review ?? {};
    lines.push(`RESULT: STRUCTURAL PASS (exit ${report.exitCode}) — NOT RELEASE-READY: the release gate remains RED; review-gate findings=${reviewGate.count} across checks (not deduplicated); critical independent review=${review.criticalWithIndependentReview}/${review.criticalArticles}; benchmark reviewed=${review.benchmarkReviewed}`);
  } else {
    lines.push(`RESULT: STRUCTURAL FAIL (exit ${report.exitCode}) — structural blockers=${structural.count} (${formatCodes(structural.byCode)}); review-gate findings=${reviewGate.count}`);
  }

  if (reportRel) lines.push(`evidence: ${reportRel}`);
  return lines.join('\n');
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`help coverage gate: ${error.message}`);
      console.error(USAGE);
      process.exitCode = 2;
      return;
    }
    throw error;
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }

  const now = options.now ?? new Date().toISOString();
  const nowSource = options.now ? 'flag' : 'clock';
  const mode = options.structuralOnly ? 'structural-only' : 'release';
  const sourceAbs = resolve(REPO_ROOT, options.source);

  let reportPath = null;
  try {
    if (options.report !== null) reportPath = resolveSafeReportPath(options.report, sourceAbs);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`help coverage gate: ${error.message}`);
      console.error(USAGE);
      process.exitCode = 2;
      return;
    }
    throw error;
  }

  const report = evaluateHelpGate({
    sourceAbs,
    now,
    nowSource,
    mode,
    reportRel: reportPath?.rel ?? null,
  });

  let writeFailed = false;
  if (reportPath) {
    try {
      mkdirSync(dirname(reportPath.abs), { recursive: true });
      writeFileSync(reportPath.abs, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    } catch (error) {
      writeFailed = true;
      console.error(`help coverage gate: could not write report (${error?.code ?? error?.message ?? 'write error'})`);
    }
  }

  console.log(formatSummary(report, reportPath?.rel ?? null));
  process.exitCode = writeFailed ? 1 : report.exitCode;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main(process.argv.slice(2));

export { parseArgs, resolveSafeReportPath, evaluateHelpGate, formatSummary };
