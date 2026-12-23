// V10 H08 / H07 (SW-347) — CI help coverage gate, tested as a real subprocess.
//
// The gate is `npm run check:help` -> `node scripts/check-help-coverage.mjs`.
// These tests never modify docs/help/shall-help.v1.json: the baseline is read
// as-is and must stay RED (18 critical articles without independent review,
// unreviewed benchmark). A fully reviewed/mapped synthetic fixture is built in
// the OS temp directory to prove the same strict gate can go green. Reports are
// written to unique temp names under reports/evidence and removed afterwards.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SCRIPT = path.join(ROOT, 'scripts', 'check-help-coverage.mjs');
const SOURCE_REL = 'docs/help/shall-help.v1.json';
const SOURCE_PATH = path.join(ROOT, SOURCE_REL);
const PINNED_NOW = '2026-12-23T12:00:00.000Z';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const SOURCE_TEXT = readFileSync(SOURCE_PATH, 'utf8');
const SOURCE = JSON.parse(SOURCE_TEXT);
const SOURCE_SHA = sha256(SOURCE_TEXT);
const CRITICAL_COUNT = SOURCE.articles.filter((article) => article.criticalSafety === true).length;

let tmpRoot;
const createdReports = [];

before(() => {
  tmpRoot = mkdtempSync(path.join(tmpdir(), 'shall-help-gate-'));
});

after(() => {
  if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true });
  for (const report of createdReports) rmSync(report, { force: true });
});

function runGate(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120_000,
  });
}

function newReportPath(label) {
  const rel = `reports/evidence/.tmp-v10-h08-help-coverage-ci-${process.pid}-${randomUUID()}-${label}.json`;
  const abs = path.join(ROOT, rel);
  createdReports.push(abs);
  return { rel, abs };
}

function readReport(report) {
  assert.equal(existsSync(report.abs), true, `expected report at ${report.rel}`);
  return JSON.parse(readFileSync(report.abs, 'utf8'));
}

function writeFixture(name, source) {
  const file = path.join(tmpRoot, name);
  writeFileSync(file, JSON.stringify(source), 'utf8');
  return file;
}

// Compact, fully reviewed/mapped bilingual fixture (copied from the helpQuality
// test helper). It passes every help quality dimension, the coverage check, the
// strict bundle validation and the static render without touching the real source.
const NOW = PINNED_NOW;
const BASELINE = 'baseline-306';

function makeQueries() {
  const queries = [];
  for (let i = 0; i < 45; i += 1) {
    queries.push({ id: `en-restore-${i}`, locale: 'en', query: 'restore backup', expected: ['backup-restore'] });
  }
  for (let i = 0; i < 5; i += 1) {
    queries.push({ id: `en-emergency-${i}`, locale: 'en', query: 'emergency stop', expected: ['emergency-stop'], critical: true });
  }
  for (let i = 0; i < 45; i += 1) {
    queries.push({ id: `ar-restore-${i}`, locale: 'ar', query: 'استرجاع النسخة الاحتياطية', expected: ['backup-restore'] });
  }
  for (let i = 0; i < 5; i += 1) {
    queries.push({ id: `ar-emergency-${i}`, locale: 'ar', query: 'إيقاف الطوارئ', expected: ['emergency-stop'], critical: true });
  }
  return queries;
}

function makeEmergencyArticle() {
  return {
    id: 'emergency-stop',
    slug: 'emergency-stop',
    category: 'safety',
    criticalSafety: true,
    version: '1.0.0',
    updatedAt: '2026-12-20T00:00:00Z',
    sourceStatus: 'independently-reviewed',
    verifiedAt: NOW,
    verifiedBaseline: BASELINE,
    labels: ['available'],
    errorCodes: ['emergency/stop-not-confirmed'],
    screens: ['safety'],
    actions: ['safety.emergency-stop'],
    anchors: ['stop'],
    aliases: { en: ['stop the agent', 'emergency stop'], ar: ['أوقف الوكيل', 'إيقاف الطوارئ'] },
    review: {
      status: 'reviewed',
      independent: true,
      reviewer: 'independent-content-reviewer',
      reviewedAt: NOW,
      evidenceRef: 'review-001',
    },
    locales: {
      en: {
        locale: 'en',
        title: 'Emergency stop',
        headings: ['Stop the agent now'],
        body: [{
          id: 'stop',
          level: 2,
          heading: 'Stop the agent now',
          text: 'Use Emergency stop to stop the agent immediately. If the confirmation is missing, the app shows emergency/stop-not-confirmed and keeps the current state. Confirm once to try again.',
        }],
      },
      ar: {
        locale: 'ar',
        title: 'إيقاف الطوارئ',
        headings: ['أوقف الوكيل الآن'],
        body: [{
          id: 'stop',
          level: 2,
          heading: 'أوقف الوكيل الآن',
          text: 'استخدم إيقاف الطوارئ علشان توقف الوكيل فورًا. لو التأكيد ناقص، التطبيق يعرض `emergency/stop-not-confirmed` ويسيب الحالة الحالية. أكّد مرة واحدة لإعادة المحاولة.',
        }],
      },
    },
    examples: [
      {
        id: 'ex-emergency-en',
        locale: 'en',
        synthetic: true,
        text: 'Synthetic example: ask "How do I stop the agent?" then confirm Emergency stop. If emergency/stop-not-confirmed appears, confirm once more.',
      },
      {
        id: 'ex-emergency-ar',
        locale: 'ar',
        synthetic: true,
        text: 'مثال تخيلي: اسأل «إزاي أوقف الوكيل؟» ثم أكّد إيقاف الطوارئ. لو ظهرت `emergency/stop-not-confirmed` أكّد مرة واحدة كمان.',
      },
    ],
  };
}

function makeRestoreArticle() {
  return {
    id: 'backup-restore',
    slug: 'backup-restore',
    category: 'recovery',
    criticalSafety: false,
    version: '1.0.0',
    updatedAt: '2026-12-20T00:00:00Z',
    sourceStatus: 'fixture-reviewed',
    verifiedAt: null,
    verifiedBaseline: null,
    labels: ['available'],
    errorCodes: ['backup/restore-failed'],
    screens: ['recovery'],
    actions: ['recovery.restore-backup'],
    anchors: ['restore'],
    aliases: { en: ['restore backup', 'backup restore'], ar: ['استرجاع النسخة الاحتياطية'] },
    locales: {
      en: {
        locale: 'en',
        title: 'Backup and restore',
        headings: ['Restore a backup'],
        body: [{
          id: 'restore',
          level: 2,
          heading: 'Restore a backup',
          text: 'Use Restore backup to open the staged backup. If the backup cannot be restored, read backup/restore-failed and check the manifest before trying again.',
        }],
      },
      ar: {
        locale: 'ar',
        title: 'استرجاع النسخة الاحتياطية',
        headings: ['استرجاع نسخة احتياطية'],
        body: [{
          id: 'restore',
          level: 2,
          heading: 'استرجاع نسخة احتياطية',
          text: 'استخدم استرجاع النسخة الاحتياطية لفتح النسخة المرحّلة. لو فشل الاسترجاع، اقرأ \u2068backup/restore-failed\u2069 وافحص القائمة قبل إعادة المحاولة.',
        }],
      },
    },
    examples: [
      {
        id: 'ex-restore-en',
        locale: 'en',
        synthetic: true,
        text: 'Synthetic example: open Restore backup, read backup/restore-failed if the manifest check fails, then try again.',
      },
      {
        id: 'ex-restore-ar',
        locale: 'ar',
        synthetic: true,
        text: 'مثال تخيلي: افتح استرجاع النسخة الاحتياطية، ولو ظهر \u2068backup/restore-failed\u2069 افحص القائمة ثم أعد المحاولة.',
      },
    ],
  };
}

// A compact but complete bilingual synthetic fixture. It follows the
// shall-help.v1 source shape and passes every audit dimension. Tests mutate a
// fresh copy to prove each failure class fires with a plain remedy.
function makeValidSource() {
  return {
    schema: 'shall.help.source.v1',
    version: '1.0.0',
    updatedAt: NOW,
    evaluatedAt: NOW,
    sourceStatus: 'reviewed-fixture',
    reviewed: true,
    author: 'help-author',
    defaultLocale: 'en',
    fallbackLocale: 'en',
    locales: ['en', 'ar'],
    requiredLocales: ['en', 'ar'],
    localeDirections: { en: 'ltr', ar: 'rtl' },
    policy: { behaviorBaseline: BASELINE, staleCriticalAfterDays: 120 },
    statusLabels: { available: { en: 'Available', ar: 'متاح' } },
    uiText: { helpCenter: { en: 'Help Center', ar: 'مركز المساعدة' } },
    categories: {
      safety: { en: 'Safety', ar: 'الأمان' },
      recovery: { en: 'Recovery', ar: 'الاستعادة' },
    },
    errorCodes: [
      {
        code: 'emergency/stop-not-confirmed',
        articleId: 'emergency-stop',
        anchor: 'stop',
        summary: {
          en: 'The stop confirmation is missing; confirm once and try again.',
          ar: 'تأكيد الإيقاف ناقص؛ أكّد مرة واحدة وأعد المحاولة.',
        },
      },
      {
        code: 'backup/restore-failed',
        articleId: 'backup-restore',
        anchor: 'restore',
        summary: {
          en: 'The staged backup could not be restored; check the manifest.',
          ar: 'لم يتم استرجاع النسخة المرحّلة؛ افحص القائمة.',
        },
      },
    ],
    flags: [],
    inventory: {
      screens: [
        { id: 'safety', labels: { en: 'Safety', ar: 'الأمان' }, availability: 'available' },
        { id: 'recovery', labels: { en: 'Recovery', ar: 'الاستعادة' }, availability: 'available' },
      ],
      actions: [
        { id: 'safety.emergency-stop', screenId: 'safety', labels: { en: 'Emergency stop', ar: 'إيقاف الطوارئ' }, availability: 'available' },
        { id: 'recovery.restore-backup', screenId: 'recovery', labels: { en: 'Restore backup', ar: 'استرجاع النسخة الاحتياطية' }, availability: 'available' },
      ],
    },
    articles: [makeEmergencyArticle(), makeRestoreArticle()],
    helpCapability: { readOnly: true, noAction: true },
    interactiveEntries: [{
      id: 'help.emergency-stop',
      articleId: 'emergency-stop',
      anchor: 'stop',
      accessibleName: { en: 'Help: Emergency stop', ar: 'مساعدة: إيقاف الطوارئ' },
      role: 'dialog',
      keyboardTrigger: ['Enter', 'Space'],
      escapeCloses: true,
      focusReturn: true,
      reducedMotion: 'honor',
      hoverOnly: false,
      readOnly: true,
      noAction: true,
    }],
    benchmark: {
      reviewed: true,
      reviewedBy: 'independent-benchmark-reviewer',
      reviewedAt: NOW,
      authoredBy: 'help-author',
      status: 'reviewed-fixture-benchmark',
      queries: makeQueries(),
    },
  };
}

function reviewedFixture() {
  return makeValidSource();
}

// Same fixture with only the independent-review/verification fields removed:
// structural checks must still pass while the release gate stays RED.
function pendingReviewFixture() {
  const source = makeValidSource();
  source.reviewed = false;
  source.sourceStatus = 'baseline-authored-unreviewed';
  for (const article of source.articles) {
    if (article.criticalSafety !== true) continue;
    article.verifiedAt = null;
    article.verifiedBaseline = null;
    article.sourceStatus = 'baseline-authored-unreviewed';
    delete article.review;
  }
  source.benchmark.reviewed = false;
  source.benchmark.reviewedBy = null;
  source.benchmark.reviewedAt = null;
  source.benchmark.status = 'provisional-fixture-benchmark';
  return source;
}

// Structural gaps only: anchor/body mismatch, missing ar translation, unmapped screen.
function brokenStructureFixture() {
  const source = makeValidSource();
  const victim = source.articles.find((article) => article.id === 'emergency-stop');
  victim.anchors = ['different-anchor'];
  delete source.articles.find((article) => article.id === 'backup-restore').locales.ar;
  source.inventory.screens.push({ id: 'w347-unmapped-screen', labels: { en: 'Unmapped', ar: 'غير معيّن' }, availability: 'available' });
  return source;
}

test('package exposes the real CI command and the script exists', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['check:help'], 'node scripts/check-help-coverage.mjs');
  assert.equal(existsSync(SCRIPT), true);
});

test('default release run on the real source exits non-zero RED and writes honest report evidence', () => {
  const report = newReportPath('real-source');
  const args = ['--now', PINNED_NOW, '--report', report.rel];

  const first = runGate(args);
  assert.equal(first.status, 1, first.stderr);
  assert.equal(first.stderr, '');
  assert.match(first.stdout, /RELEASE gate \(strict, default\)/);
  assert.match(first.stdout, /RESULT: FAIL \(exit 1\)/);
  assert.match(first.stdout, /release gate RED/);
  assert.doesNotMatch(first.stdout, /release gate GREEN/);
  assert.match(first.stdout, /independent review=0\/18|independent review=0\/\d+/);

  const json = JSON.parse(readFileSync(report.abs, 'utf8'));
  assert.equal(json.schema, 'shall.help.coverage-gate.v1');
  assert.equal(json.mode, 'release');
  assert.equal(json.now, PINNED_NOW);
  assert.equal(json.nowSource, 'flag');
  assert.equal(json.source.path, SOURCE_REL);
  assert.equal(json.source.sha256, SOURCE_SHA);
  assert.equal(json.source.version, SOURCE.version);
  assert.equal(json.source.articles, SOURCE.articles.length);
  assert.equal(json.source.criticalArticles, CRITICAL_COUNT);
  assert.equal(json.source.canonicalHash.length, 64);

  // The gate must be RED for the honest reason, never for a crash or an invalid check.
  assert.equal(json.error, null);
  assert.equal(json.ok, false);
  assert.equal(json.gatePassed, false);
  assert.equal(json.releaseReady, false);
  assert.equal(json.exitCode, 1);
  assert.equal(json.checks.bundle.ok, false);
  assert.equal(json.checks.bundle.strict, true);
  assert.equal(json.checks.bundle.reviewReady, false);
  assert.equal(json.checks.bundle.coverageOk, false);
  assert.equal(json.checks.coverage.ok, false);
  assert.equal(json.checks.quality.ok, false);
  assert.equal(json.checks.static.ok, true);

  // Baseline facts: all 18 critical articles unverified/unreviewed, benchmark unreviewed,
  // and zero structural gaps (mappings, anchors, locales are all satisfied).
  assert.equal(CRITICAL_COUNT, 18);
  assert.equal(json.summary.articles.critical, CRITICAL_COUNT);
  assert.equal(json.summary.articles.criticalWithIndependentReview, 0);
  assert.equal(json.checks.quality.byCode['missing-critical-verification'], CRITICAL_COUNT);
  assert.equal(json.checks.quality.byCode['critical-review-missing'], CRITICAL_COUNT);
  assert.equal(json.checks.quality.byCode['benchmark-unreviewed'], 1);
  assert.equal(json.checks.coverage.byCode['missing-critical-verification'], CRITICAL_COUNT);
  assert.equal(json.checks.bundle.criticalUnreviewed, CRITICAL_COUNT);
  assert.equal(json.checks.quality.benchmark.reviewed, false);
  assert.equal(json.checks.quality.benchmark.total, SOURCE.benchmark.queries.length);
  assert.equal(json.checks.quality.benchmark.top1Rate, 1);
  assert.equal(json.checks.quality.benchmark.top3Rate, 1);
  assert.equal(json.summary.review.sourceReviewed, false);
  assert.equal(json.summary.review.benchmarkReviewed, false);

  assert.equal(json.summary.screens.missing, 0);
  assert.equal(json.summary.screens.mapped, json.summary.screens.total);
  assert.equal(json.summary.actions.missing, 0);
  assert.equal(json.summary.actions.mapped, json.summary.actions.total);
  assert.deepEqual(json.summary.locales.required, SOURCE.requiredLocales);
  assert.equal(json.blocking.structural.count, 0);
  assert.ok(json.blocking.reviewGate.count > 0);
  assert.ok(json.blocking.reviewGate.byCode['missing-critical-verification'] >= CRITICAL_COUNT);
  assert.equal(json.blockers.length, json.blocking.structural.count + json.blocking.reviewGate.count);
  assert.ok(Array.isArray(json.limits) && json.limits.length > 0);
  assert.ok(json.limits.some((line) => /structural-only/i.test(line)));
});

test('fully reviewed/mapped synthetic fixture passes the same strict gate, deterministically', () => {
  const fixture = reviewedFixture();
  const fixturePath = writeFixture('reviewed-fixture.json', fixture);
  const fixtureRaw = readFileSync(fixturePath, 'utf8');
  const report = newReportPath('reviewed-fixture');
  const args = ['--source', fixturePath, '--now', PINNED_NOW, '--report', report.rel];

  const result = runGate(args);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /RESULT: PASS \(exit 0\)/);
  assert.match(result.stdout, /release gate GREEN/);

  const reportText = readFileSync(report.abs, 'utf8');
  const json = readReport(report);
  assert.equal(json.mode, 'release');
  assert.equal(json.releaseReady, true);
  assert.equal(json.ok, true);
  assert.equal(json.gatePassed, true);
  assert.equal(json.structuralOk, true);
  assert.equal(json.exitCode, 0);
  assert.equal(json.error, null);
  for (const check of ['bundle', 'coverage', 'quality', 'static']) {
    assert.equal(json.checks[check].ok, true, `${check} should pass for the reviewed fixture`);
    assert.equal(json.checks[check].status, 'pass');
  }
  assert.equal(json.checks.bundle.strict, true);
  assert.equal(json.checks.bundle.reviewReady, true);
  assert.equal(json.checks.quality.findings, 0);
  assert.equal(json.checks.quality.benchmark.reviewed, true);
  assert.equal(json.checks.bundle.criticalUnreviewed, 0);
  assert.equal(json.blocking.structural.count, 0);
  assert.equal(json.blocking.reviewGate.count, 0);
  assert.equal(json.blockers.length, 0);
  assert.equal(json.source.sha256, sha256(fixtureRaw));
  assert.notEqual(json.source.sha256, SOURCE_SHA);

  // The synthetic fixture was a temp copy: the real source must be untouched.
  assert.equal(readFileSync(SOURCE_PATH, 'utf8'), SOURCE_TEXT);
  assert.equal(sha256(readFileSync(SOURCE_PATH)), SOURCE_SHA);

  // Deterministic: identical args -> identical stdout and byte-identical report.
  const second = runGate(args);
  assert.equal(second.status, 0);
  assert.equal(second.stdout, result.stdout);
  assert.equal(readFileSync(report.abs, 'utf8'), reportText);
});

test('--structural-only passes structure with reviews pending but never claims release readiness', () => {
  const fixturePath = writeFixture('pending-review-fixture.json', pendingReviewFixture());
  const report = newReportPath('structural-only');
  const result = runGate(['--source', fixturePath, '--structural-only', '--now', PINNED_NOW, '--report', report.rel]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /STRUCTURAL-ONLY \(NON-RELEASE\)/);
  assert.match(result.stdout, /NOT RELEASE-READY/);
  assert.doesNotMatch(result.stdout, /release gate GREEN/);

  const json = readReport(report);
  assert.equal(json.mode, 'structural-only');
  assert.equal(json.structuralOk, true);
  assert.equal(json.releaseReady, false);
  assert.equal(json.ok, true);
  assert.equal(json.gatePassed, true);
  assert.equal(json.exitCode, 0);
  assert.equal(json.blocking.structural.count, 0);
  assert.ok(json.blocking.reviewGate.count > 0);
  assert.equal(json.checks.quality.ok, false);
  assert.equal(json.summary.review.benchmarkReviewed, false);
  assert.equal(json.summary.review.criticalWithIndependentReview, 0);
  assert.equal(json.checks.quality.byCode['missing-critical-verification'], 1);
  assert.equal(json.checks.quality.byCode['critical-review-missing'], 1);
  assert.equal(json.checks.quality.byCode['benchmark-unreviewed'], 1);
});

test('--structural-only still fails structural gaps: broken anchor, missing locale, unmapped screen', () => {
  // A small deliberately broken synthetic source (fast to audit): en body
  // section id no longer matches the declared anchors, the ar translation is
  // missing, and an inventory screen has no article mapping.
  const broken = brokenStructureFixture();
  const fixturePath = writeFixture('broken-fixture.json', broken);
  const report = newReportPath('broken-fixture');
  const result = runGate(['--source', fixturePath, '--structural-only', '--now', PINNED_NOW, '--report', report.rel]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /RESULT: STRUCTURAL FAIL \(exit 1\)/);
  assert.doesNotMatch(result.stdout, /STRUCTURAL PASS/);

  const json = readReport(report);
  assert.equal(json.structuralOk, false);
  assert.equal(json.releaseReady, false);
  assert.equal(json.ok, false);
  assert.equal(json.exitCode, 1);
  assert.ok(json.blocking.structural.count > 0);
  const structuralCodes = Object.keys(json.blocking.structural.byCode);
  assert.ok(structuralCodes.includes('broken-anchor'), `expected broken-anchor in ${structuralCodes}`);
  assert.ok(
    structuralCodes.some((code) => /locale|translation/.test(code)),
    `expected a locale/translation failure in ${structuralCodes}`,
  );
  assert.ok(structuralCodes.includes('missing-help-mapping'), `expected missing-help-mapping in ${structuralCodes}`);
  assert.ok(json.blockers.some((blocker) => blocker.reviewGate === false && blocker.code === 'broken-anchor'));
});

test('missing and corrupt sources fail closed with concise output and report evidence', () => {
  const missingReport = newReportPath('missing-source');
  const missing = runGate([
    '--source', 'docs/help/w347-does-not-exist.json',
    '--now', PINNED_NOW,
    '--report', missingReport.rel,
  ]);
  assert.equal(missing.status, 1);
  assert.equal(missing.stderr, '');
  assert.match(missing.stdout, /source-missing/);
  assert.match(missing.stdout, /RESULT: FAIL \(exit 1\)/);
  assert.doesNotMatch(missing.stdout, /RESULT: PASS|release gate GREEN/);
  const missingJson = readReport(missingReport);
  assert.equal(missingJson.error.code, 'source-missing');
  assert.equal(missingJson.ok, false);
  assert.equal(missingJson.releaseReady, false);
  assert.equal(missingJson.exitCode, 1);
  assert.equal(missingJson.checks.coverage.status, 'not-run');
  assert.equal(missingJson.blocking.structural.count, 1);

  const corruptPath = path.join(tmpRoot, 'corrupt-help-source.json');
  writeFileSync(corruptPath, '{ not valid json', 'utf8');
  const corruptReport = newReportPath('corrupt-source');
  const corrupt = runGate(['--source', corruptPath, '--now', PINNED_NOW, '--report', corruptReport.rel]);
  assert.equal(corrupt.status, 1);
  assert.equal(corrupt.stderr, '');
  assert.match(corrupt.stdout, /source-invalid-json/);
  assert.match(corrupt.stdout, /RESULT: FAIL \(exit 1\)/);
  const corruptJson = readReport(corruptReport);
  assert.equal(corruptJson.error.code, 'source-invalid-json');
  assert.equal(corruptJson.ok, false);
  assert.equal(corruptJson.releaseReady, false);
  assert.equal(corruptJson.exitCode, 1);
  assert.equal(corruptJson.checks.quality.status, 'not-run');
  assert.doesNotMatch(corrupt.stdout, /\n\s+at /); // no stack trace / crash dump
});

test('invalid arguments fail safe with exit 2 and write nothing', () => {
  const escapeOutside = path.resolve(ROOT, '..', 'w347-help-gate-escape.json');
  const absoluteOutside = path.join(tmpdir(), `w347-help-gate-${process.pid}.json`);
  const badTextPath = path.join(ROOT, 'reports', 'evidence', `w347-help-gate-${process.pid}.txt`);

  const cases = [
    ['--bogus'],
    ['--report'],
    ['--report', '../w347-help-gate-escape.json'],
    ['--report', absoluteOutside],
    ['--report', `reports/evidence/../docs/help/shall-help.v1.json`],
    ['--report', 'reports/evidence/w347-help-gate.txt'],
    ['--report', 'reports/evidence/w347-help-gate.txt.json/../x.json'],
    ['--now', 'not-a-clock'],
    ['--now', '2026-12-23T00:00:00'],
    ['--source', 'docs/help/shall-help.v1.json', '--source', 'docs/help/shall-help.v1.json'],
    ['--structural-only', '--structural-only'],
  ];

  for (const args of cases) {
    const result = runGate(args);
    assert.equal(result.status, 2, `expected usage exit 2 for ${JSON.stringify(args)}; got ${result.status}: ${result.stderr}`);
    assert.equal(result.stdout, '', `usage error must not print a passing summary for ${JSON.stringify(args)}`);
    assert.match(result.stderr, /help coverage gate:/);
    assert.match(result.stderr, /Usage: node scripts\/check-help-coverage\.mjs/);
  }

  for (const stray of [escapeOutside, absoluteOutside, badTextPath]) {
    assert.equal(existsSync(stray), false, `invalid args must not create ${stray}`);
  }
  assert.equal(existsSync(path.join(ROOT, 'reports/evidence/w347-help-gate.txt.json')), false);
  assert.equal(readFileSync(SOURCE_PATH, 'utf8'), SOURCE_TEXT);
  assert.equal(sha256(readFileSync(SOURCE_PATH)), SOURCE_SHA);
});
