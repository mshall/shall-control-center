// V10 H05/H06/H07 — fixture tests for the pure deterministic help quality,
// accessibility and localization audit.
//
// The audit is pure: the versioned help source and optional rendered metadata
// are injected here. The test reads docs/help only to audit the real baseline
// honestly; helpQuality.js never reads a file, calls the network or acts on
// help content.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import * as helpQuality from '../src/helpQuality.js';
import {
  auditHelpQuality,
  checkHelpQuality,
  helpTextDirection,
  detectUnsafeHelpPatterns,
  HELP_QUALITY_SCHEMA,
  HELP_QUALITY_POLICY,
  HELP_QUALITY_DIMENSIONS,
  HELP_RTL_LOCALES,
  HELP_SANITIZER_RULE_IDS,
} from '../src/helpQuality.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SOURCE_PATH = path.join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const MODULE_PATH = path.join(REPO_ROOT, 'packages/shall-product/src/helpQuality.js');
const HELP_SOURCE = JSON.parse(readFileSync(SOURCE_PATH, 'utf8'));
const MODULE_TEXT = readFileSync(MODULE_PATH, 'utf8');

const NOW = '2026-12-23T00:00:00Z';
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

function makeValidRendered() {
  return {
    localeDirections: { en: 'ltr', ar: 'rtl' },
    helpCapability: { readOnly: true, noAction: true },
    entries: [{
      id: 'help.emergency-stop',
      articleId: 'emergency-stop',
      anchor: 'stop',
      locale: 'ar',
      lang: 'ar',
      dir: 'rtl',
      accessibleName: 'مساعدة: إيقاف الطوارئ',
      keyboardTrigger: ['Enter', 'Space'],
      escapeCloses: true,
      focusReturn: true,
      reducedMotion: 'honor',
      hoverOnly: false,
      readOnly: true,
      noAction: true,
      headingLevels: [1, 2],
    }],
  };
}

function validAudit(mutateSource = () => {}, mutateRendered = () => {}) {
  const source = makeValidSource();
  const rendered = makeValidRendered();
  mutateSource(source);
  mutateRendered(rendered);
  return auditHelpQuality(source, { now: NOW, rendered });
}

function assertFinding(report, code, extra = {}) {
  const finding = report.findings.find((entry) => {
    if (entry.code !== code) return false;
    return Object.entries(extra).every(([key, value]) => entry[key] === value);
  });
  assert.ok(
    finding,
    `expected finding ${code} ${JSON.stringify(extra)}; got ${[...new Set(report.findings.map((entry) => entry.code))].join(', ')}`,
  );
  assert.equal(typeof finding.remedy, 'string');
  assert.ok(finding.remedy.length > 20, `finding ${code} must carry a plain remedy`);
  assert.equal(report.ok, false, 'a finding must make the report not ok');
  return finding;
}

// ---------------------------------------------------------------------------
// Green fixture
// ---------------------------------------------------------------------------

test('valid bilingual fixture: reviewed, localized, isolated, accessible and benchmarked passes', () => {
  const source = makeValidSource();
  const rendered = makeValidRendered();
  const sourceSnapshot = JSON.stringify(source);
  const renderedSnapshot = JSON.stringify(rendered);

  const report = auditHelpQuality(source, { now: NOW, rendered });
  assert.equal(report.schema, HELP_QUALITY_SCHEMA);
  assert.equal(report.version, 1);
  assert.equal(report.ok, true, JSON.stringify(report.findings.slice(0, 5)));
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.criticalFailures, []);
  assert.equal(report.summary.findings, 0);
  assert.equal(report.summary.articles.total, 2);
  assert.equal(report.summary.articles.critical, 1);
  assert.equal(report.summary.articles.fullyLocalized, 2);
  assert.equal(report.summary.articles.criticalWithIndependentReview, 1);
  assert.deepEqual(report.summary.interactiveEntries, { source: 1, rendered: 1 });
  assert.deepEqual(report.summary.byCode, {});
  assert.equal(report.benchmark.ok, true);
  assert.equal(report.benchmark.total, 100);
  assert.equal(report.benchmark.top1Rate, 1);
  assert.equal(report.benchmark.top3Rate, 1);
  assert.equal(report.benchmark.critical.total, 10);
  assert.equal(report.benchmark.critical.top1Hit, 10);
  assert.equal(report.benchmark.critical.allTop1Hit, true);
  assert.equal(report.benchmark.rows.length, 100);
  assert.equal(report.summary.benchmark.ok, true);
  // Declared floors: options can raise thresholds but never lower them.
  const lowered = auditHelpQuality(source, {
    now: NOW,
    rendered,
    thresholds: { top1Rate: 0.1, top3Rate: 0.1, minQueriesPerPrimaryLocale: 1 },
  });
  assert.equal(lowered.policy.top1Rate, HELP_QUALITY_POLICY.top1Rate);
  assert.equal(lowered.policy.top3Rate, HELP_QUALITY_POLICY.top3Rate);
  assert.equal(lowered.policy.minQueriesPerPrimaryLocale, HELP_QUALITY_POLICY.minQueriesPerPrimaryLocale);
  // Repeated audit is deterministic and never mutates its inputs.
  const again = auditHelpQuality(source, { now: NOW, rendered });
  assert.deepEqual(again, report);
  assert.equal(JSON.stringify(source), sourceSnapshot);
  assert.equal(JSON.stringify(rendered), renderedSnapshot);
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
  assert.equal(checkHelpQuality, auditHelpQuality);
  assert.equal(report.audit.readOnly, true);
  assert.equal(report.audit.noAction, true);
  assert.equal(report.audit.deterministic, true);
  // Rendered metadata is optional: the source-level declarations alone pass.
  const withoutRendered = auditHelpQuality(makeValidSource(), { now: NOW });
  assert.equal(withoutRendered.ok, true, JSON.stringify(withoutRendered.findings.slice(0, 3)));
  assert.equal(withoutRendered.summary.interactiveEntries.rendered, 0);
});

// ---------------------------------------------------------------------------
// Locales and translations
// ---------------------------------------------------------------------------

test('locales: required locales and fallback must be explicit, with plain remedies', () => {
  const noFallback = validAudit((source) => { delete source.fallbackLocale; });
  const fallbackFinding = assertFinding(noFallback, 'missing-explicit-fallback');
  assert.match(fallbackFinding.remedy, /fallbackLocale/i);

  const badFallback = validAudit((source) => { source.fallbackLocale = 'fr'; });
  assertFinding(badFallback, 'missing-explicit-fallback', { locale: 'fr' });

  const noRequired = validAudit((source) => { delete source.requiredLocales; });
  assertFinding(noRequired, 'missing-required-locales');

  const undeclared = validAudit((source) => { source.requiredLocales.push('fr'); });
  assertFinding(undeclared, 'required-locale-undeclared', { locale: 'fr' });

  const badDefault = validAudit((source) => { source.defaultLocale = 'zz'; });
  assertFinding(badDefault, 'missing-default-locale');
});

test('translation: a missing required translation or broken anchor parity fails closed', () => {
  const missingAr = validAudit((source) => { delete source.articles[0].locales.ar; });
  const finding = assertFinding(missingAr, 'missing-translation', { locale: 'ar', articleId: 'emergency-stop' });
  assert.match(finding.remedy, /translation/i);

  const blankTitle = validAudit((source) => { source.articles[1].locales.en.title = '   '; });
  assertFinding(blankTitle, 'missing-translation', { locale: 'en', articleId: 'backup-restore' });

  const blankSummary = validAudit((source) => { delete source.errorCodes[0].summary.ar; });
  assertFinding(blankSummary, 'missing-translation', { locale: 'ar' });

  const shifted = validAudit((source) => { source.articles[0].locales.ar.body[0].id = 'shifted'; });
  assertFinding(shifted, 'translation-section-mismatch', { locale: 'ar', articleId: 'emergency-stop' });

  const headings = validAudit((source) => { source.articles[1].locales.en.headings = ['Wrong heading']; });
  assertFinding(headings, 'translation-section-mismatch', { locale: 'en', articleId: 'backup-restore' });
});

// ---------------------------------------------------------------------------
// Structure / heading hierarchy
// ---------------------------------------------------------------------------

test('structure: heading hierarchy, section shape and duplicate headings fail with remedies', () => {
  const skipped = validAudit((source) => { source.articles[0].locales.en.body[0].level = 4; });
  const skippedFinding = assertFinding(skipped, 'heading-hierarchy', { locale: 'en', articleId: 'emergency-stop' });
  assert.match(skippedFinding.remedy, /h2|heading/i);

  const renderedSkip = validAudit(() => {}, (rendered) => { rendered.entries[0].headingLevels = [1, 3]; });
  assertFinding(renderedSkip, 'heading-hierarchy');

  const missingText = validAudit((source) => { source.articles[1].locales.en.body[0].text = ''; });
  assertFinding(missingText, 'invalid-section', { locale: 'en', articleId: 'backup-restore' });

  const duplicate = validAudit((source) => {
    const article = source.articles[1];
    article.anchors.push('extra');
    article.locales.en.body.push({ ...article.locales.en.body[0], id: 'extra', heading: 'Restore a backup' });
    article.locales.en.headings = ['Restore a backup', 'Restore a backup'];
  });
  assertFinding(duplicate, 'duplicate-heading', { locale: 'en', articleId: 'backup-restore' });

  const badSlug = validAudit((source) => { source.articles[0].slug = 'Emergency Stop'; });
  assertFinding(badSlug, 'invalid-anchor', { articleId: 'emergency-stop' });
});

// ---------------------------------------------------------------------------
// RTL / bidi
// ---------------------------------------------------------------------------

test('rtl: Arabic direction, bidi isolates and preserved technical identifiers are enforced', () => {
  const wrongDirection = validAudit((source) => { source.localeDirections.ar = 'ltr'; });
  const finding = assertFinding(wrongDirection, 'wrong-locale-direction', { locale: 'ar' });
  assert.match(finding.remedy, /rtl/i);

  const missingDirection = validAudit(
    (source) => { delete source.localeDirections; },
    (rendered) => { delete rendered.localeDirections; },
  );
  // The rendered entry still declares ar/rtl, so only en lacks a declaration.
  assertFinding(missingDirection, 'missing-locale-direction', { locale: 'en' });
  assert.ok(!missingDirection.findings.some((entry) => entry.code === 'missing-locale-direction' && entry.locale === 'ar'));

  // Rendered metadata alone may carry the direction declaration for Arabic.
  const renderedOnlyDirection = validAudit((source) => { delete source.localeDirections; });
  assert.equal(renderedOnlyDirection.ok, true, JSON.stringify(renderedOnlyDirection.findings.slice(0, 3)));
  // Removing one locale's direction from the map is a direction finding, not a
  // missing translation of the direction string itself.
  const partialDirection = validAudit(
    (source) => { delete source.localeDirections.en; },
    (rendered) => { delete rendered.localeDirections.en; },
  );
  assertFinding(partialDirection, 'missing-locale-direction', { locale: 'en' });
  assert.ok(!partialDirection.findings.some((entry) => entry.code === 'missing-translation'));

  const rawIdentifier = validAudit((source) => {
    const text = source.articles[0].locales.ar.body[0].text;
    source.articles[0].locales.ar.body[0].text = text.replace('`emergency/stop-not-confirmed`', 'emergency/stop-not-confirmed');
  });
  const isolation = assertFinding(rawIdentifier, 'bidi-identifier-not-isolated', {
    locale: 'ar',
    identifier: 'emergency/stop-not-confirmed',
  });
  assert.match(isolation.remedy, /isolate|<bdi>|inline code/i);
  assert.ok(!JSON.stringify(isolation.message).includes('\u2068'), 'never echo isolate controls');

  const unbalanced = validAudit((source) => {
    source.articles[0].locales.ar.body[0].text += ' \u2068forced';
  });
  assertFinding(unbalanced, 'bidi-control-unbalanced', { locale: 'ar' });

  const altered = validAudit((source) => {
    const text = source.articles[0].locales.ar.body[0].text;
    source.articles[0].locales.ar.body[0].text = text.replace('`emergency/stop-not-confirmed`', 'رمز التأكيد');
  });
  const preserved = assertFinding(altered, 'bidi-identifier-not-preserved', {
    locale: 'ar',
    identifier: 'emergency/stop-not-confirmed',
  });
  assert.match(preserved.remedy, /exactly|translated|transliterated/i);
  // The Arabic article still declares an RTL direction; only isolation/preservation failed.
  assert.ok(!altered.findings.some((entry) => entry.code === 'wrong-locale-direction'));
});

// ---------------------------------------------------------------------------
// Accessibility metadata for interactive help entries
// ---------------------------------------------------------------------------

test('accessibility: accessible name, keyboard trigger, Escape, focus return and reduced motion are required', () => {
  const noName = validAudit((source) => { delete source.interactiveEntries[0].accessibleName; });
  const nameFinding = assertFinding(noName, 'missing-accessible-name');
  assert.match(nameFinding.remedy, /accessibleName|accessible name/i);

  const noArabicName = validAudit((source) => { delete source.interactiveEntries[0].accessibleName.ar; });
  assertFinding(noArabicName, 'missing-accessible-name', { locale: 'ar' });

  const noKey = validAudit((source) => { delete source.interactiveEntries[0].keyboardTrigger; });
  const keyFinding = assertFinding(noKey, 'missing-keyboard-trigger');
  assert.match(keyFinding.remedy, /Enter|keyboard/i);

  const hover = validAudit((source) => {
    source.interactiveEntries[0].hoverOnly = true;
    source.interactiveEntries[0].keyboardTrigger = [];
  });
  const hoverFinding = assertFinding(hover, 'hover-only-help');
  assert.match(hoverFinding.remedy, /hover|keyboard/i);

  const noEscape = validAudit((source) => { delete source.interactiveEntries[0].escapeCloses; });
  const escapeFinding = assertFinding(noEscape, 'missing-escape-close');
  assert.match(escapeFinding.remedy, /Escape/i);

  const noFocus = validAudit((source) => { delete source.interactiveEntries[0].focusReturn; });
  const focusFinding = assertFinding(noFocus, 'missing-focus-return');
  assert.match(focusFinding.remedy, /focus/i);

  const noMotion = validAudit((source) => { source.interactiveEntries[0].reducedMotion = 'none'; });
  const motionFinding = assertFinding(noMotion, 'missing-reduced-motion');
  assert.match(motionFinding.remedy, /reduced-motion|prefers-reduced-motion/i);

  const renderedNoFocus = validAudit(() => {}, (rendered) => { delete rendered.entries[0].focusReturn; });
  assertFinding(renderedNoFocus, 'missing-focus-return');

  const renderedBadHeading = validAudit(() => {}, (rendered) => { rendered.entries[0].headingLevels = [2, 4]; });
  assertFinding(renderedBadHeading, 'heading-hierarchy');

  const badAnchor = validAudit((source) => { source.interactiveEntries[0].anchor = 'ghost'; });
  assertFinding(badAnchor, 'broken-help-link', { kind: 'interactive-entry' });
});

// ---------------------------------------------------------------------------
// Capability
// ---------------------------------------------------------------------------

test('capability: help must be read-only and no-action, and cannot expose executable fields', () => {
  const actionable = validAudit((source) => { source.helpCapability.noAction = false; });
  const actionableFinding = assertFinding(actionable, 'help-capability-actionable');
  assert.match(actionableFinding.remedy, /noAction|read-only|never/i);

  const writable = validAudit((source) => { source.helpCapability.readOnly = false; });
  const writableFinding = assertFinding(writable, 'help-capability-not-readonly');
  assert.match(writableFinding.remedy, /readOnly|read-only/i);

  const missing = validAudit(
    (source) => { delete source.helpCapability; },
    (rendered) => { delete rendered.helpCapability; },
  );
  assertFinding(missing, 'missing-help-capability');

  const executable = validAudit((source) => { source.interactiveEntries[0].action = 'execute'; });
  assertFinding(executable, 'help-capability-actionable');

  const renderedActionable = validAudit(() => {}, (rendered) => { rendered.helpCapability.noAction = false; });
  assertFinding(renderedActionable, 'help-capability-actionable');
});

// ---------------------------------------------------------------------------
// Examples + sanitizer
// ---------------------------------------------------------------------------

test('examples: unsafe credentials, private paths, owner markers and emails are rejected without echoing secrets', () => {
  const fakeJwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJzeW50aGV0aWMifQ', 'c2lnbmF0dXJl'].join('.');
  const fakeBearer = ['Authorization:', 'Bearer', 'A'.repeat(24)].join(' ');
  const privatePath = ['/Users/', 'owner', '/Documents/private.txt'].join('');
  const cases = [
    [(source) => { source.articles[0].examples[0].text += ` ${fakeJwt}`; }, 'jwt-token', fakeJwt],
    [(source) => { source.articles[0].examples[0].text += ` ${fakeBearer}`; }, 'bearer-token', fakeBearer],
    [(source) => { source.articles[0].examples[0].text += ` ${privatePath}`; }, 'private-absolute-path', privatePath],
    [(source) => { source.articles[0].examples[0].text += ' SHALL_OWNER_EMAIL'; }, 'owner-real-env-marker', 'SHALL_OWNER_EMAIL'],
    [(source) => { source.articles[0].examples[0].text += ' Contact owner@real-domain.test.'; }, 'real-email', 'owner@real-domain.test'],
  ];
  for (const [mutate, pattern, secret] of cases) {
    const report = validAudit(mutate);
    const finding = assertFinding(report, 'unsafe-example', { pattern });
    assert.match(finding.remedy, /placeholder|synthetic|invented|neutral|example\.invalid/i);
    assert.ok(!JSON.stringify(finding).includes(secret), `finding for ${pattern} must not echo the matched value`);
  }
  assert.ok(HELP_SANITIZER_RULE_IDS.includes('jwt-token'));
  assert.ok(HELP_SANITIZER_RULE_IDS.includes('private-absolute-path'));
  assert.deepEqual(detectUnsafeHelpPatterns('plain synthetic help text'), []);
  assert.ok(detectUnsafeHelpPatterns(fakeBearer).some((hit) => hit.id === 'bearer-token'));

  const bodyUnsafe = validAudit((source) => { source.articles[0].locales.en.body[0].text += ` ${fakeJwt}`; });
  assertFinding(bodyUnsafe, 'unsafe-content', { pattern: 'jwt-token' });

  const missing = validAudit((source) => { delete source.articles[0].examples; });
  assertFinding(missing, 'missing-example', { articleId: 'emergency-stop' });

  const notSynthetic = validAudit((source) => { source.articles[0].examples[0].synthetic = false; });
  assertFinding(notSynthetic, 'example-not-marked-synthetic', { articleId: 'emergency-stop' });

  const missingLocale = validAudit((source) => {
    source.articles[0].examples = source.articles[0].examples.filter((example) => example.locale !== 'ar');
  });
  assertFinding(missingLocale, 'missing-example', { articleId: 'emergency-stop', locale: 'ar' });
});

// ---------------------------------------------------------------------------
// Review + staleness
// ---------------------------------------------------------------------------

test('review: critical instructions need current verifiedAt and independent review, never self-certified', () => {
  const noVerified = validAudit((source) => { source.articles[0].verifiedAt = null; });
  let finding = assertFinding(noVerified, 'missing-critical-verification', { critical: true });
  assert.match(finding.remedy, /Verify|verifiedAt|independent review/i);

  const stale = validAudit((source) => { source.articles[0].verifiedAt = '2025-01-01T00:00:00Z'; });
  finding = assertFinding(stale, 'stale-critical-instruction', {
    articleId: 'emergency-stop',
    reason: 'age',
    critical: true,
  });
  assert.match(finding.remedy, /re-verify|Re-verify|verifiedAt/i);

  const baseline = validAudit((source) => { source.articles[0].verifiedBaseline = 'old-baseline'; });
  assertFinding(baseline, 'stale-critical-instruction', { reason: 'behavior-baseline', critical: true });

  const updated = validAudit((source) => {
    source.articles[0].updatedAt = '2026-12-24T00:00:00Z';
  });
  assertFinding(updated, 'stale-critical-instruction', { reason: 'verified-before-update', critical: true });
  assertFinding(updated, 'stale-critical-instruction', { reason: 'reviewed-before-update', critical: true });

  const noReview = validAudit((source) => { delete source.articles[0].review; });
  finding = assertFinding(noReview, 'critical-review-missing', { critical: true });
  assert.match(finding.remedy, /independent review|named reviewer|reviewer/i);

  const notIndependent = validAudit((source) => { source.articles[0].review.independent = false; });
  assertFinding(notIndependent, 'self-certified-review', { critical: true });

  const selfReviewer = validAudit((source) => { source.articles[0].review.reviewer = 'help-author'; });
  assertFinding(selfReviewer, 'self-certified-review', { critical: true });

  const noReviewDate = validAudit((source) => { delete source.articles[0].review.reviewedAt; });
  assertFinding(noReviewDate, 'self-certified-review', { critical: true });

  const selfStatus = validAudit((source) => { source.articles[0].review.status = 'self-reviewed'; });
  assertFinding(selfStatus, 'critical-review-missing', { critical: true });

  const contradicted = validAudit((source) => { source.articles[0].sourceStatus = 'unreviewed-fixture'; });
  assertFinding(contradicted, 'review-status-contradiction', { critical: true });

  const topLevelOnly = validAudit((source) => { delete source.articles[0].review; });
  assertFinding(topLevelOnly, 'self-certified-review', { path: 'reviewed', critical: false });

  const noClockSource = makeValidSource();
  delete noClockSource.now;
  delete noClockSource.evaluatedAt;
  delete noClockSource.updatedAt;
  const noClock = auditHelpQuality(noClockSource, { rendered: makeValidRendered() });
  assertFinding(noClock, 'missing-audit-clock', { critical: true });
  assert.match(noClock.findings.find((entry) => entry.code === 'missing-audit-clock').remedy, /options\.now|evaluatedAt/i);

  // A non-critical article that claims a review must also not self-certify.
  const nonCriticalSelf = validAudit((source) => {
    source.articles[1].review = { status: 'reviewed', independent: false, reviewer: 'help-author', reviewedAt: NOW };
  });
  assertFinding(nonCriticalSelf, 'self-certified-review', { articleId: 'backup-restore' });
});

// ---------------------------------------------------------------------------
// Help links
// ---------------------------------------------------------------------------

test('links: error codes, section anchors, inventory references and flags must resolve', () => {
  let report = validAudit((source) => { source.errorCodes[0].anchor = 'missing'; });
  let finding = assertFinding(report, 'broken-help-link', { kind: 'error-code-anchor' });
  assert.match(finding.remedy, /anchor/i);

  report = validAudit((source) => { source.errorCodes[0].articleId = 'ghost'; });
  assertFinding(report, 'broken-help-link', { kind: 'error-code' });

  report = validAudit((source) => { delete source.errorCodes[0].anchor; });
  assertFinding(report, 'broken-help-link', { kind: 'error-code-anchor' });

  report = validAudit((source) => { source.errorCodes.push({ ...source.errorCodes[0] }); });
  assertFinding(report, 'duplicate-error-code');

  report = validAudit((source) => { source.articles[0].errorCodes.push('unknown/code'); });
  assertFinding(report, 'broken-help-link', { kind: 'error-code', errorCode: 'unknown/code' });

  report = validAudit((source) => { source.articles[0].anchors.push('extra'); });
  assertFinding(report, 'translation-section-mismatch');

  report = validAudit((source) => { source.articles[0].screens.push('ghost-screen'); });
  assertFinding(report, 'broken-help-link', { kind: 'screen' });

  report = validAudit((source) => { source.articles[0].actions.push('ghost.action'); });
  assertFinding(report, 'broken-help-link', { kind: 'action' });

  report = validAudit((source) => {
    source.flags = [{ id: 'flag-x', env: 'SHALL_FLAG_X', status: 'available', articleId: 'emergency-stop', anchor: 'missing' }];
  });
  assertFinding(report, 'broken-help-link', { kind: 'flag' });

  report = validAudit((source) => {
    source.flags = [{ id: 'flag-x', status: 'available', articleId: 'ghost' }];
  });
  assertFinding(report, 'broken-help-link', { kind: 'flag' });

  report = validAudit((source) => {
    source.errorCodes[0].articleId = 'backup-restore';
    source.errorCodes[0].anchor = 'restore';
  });
  assertFinding(report, 'error-code-article-mismatch', { errorCode: 'emergency/stop-not-confirmed' });
});

// ---------------------------------------------------------------------------
// Benchmark: coverage, thresholds, critical first hit and review
// ---------------------------------------------------------------------------

test('benchmark: per-language coverage and top-1/top-3 thresholds fail with plain remedies', () => {
  const missing = validAudit((source) => {
    source.benchmark.queries = source.benchmark.queries.filter((query) => query.id !== 'ar-restore-0');
  });
  const coverage = assertFinding(missing, 'benchmark-missing-coverage', { locale: 'ar' });
  assert.equal(coverage.count, 49);
  assert.equal(coverage.required, 50);
  assert.match(coverage.remedy, /50|Add/);

  const weak = validAudit((source) => {
    let changed = 0;
    for (const query of source.benchmark.queries) {
      if (query.locale === 'en' && !query.critical && changed < 10) {
        query.expected = ['emergency-stop'];
        changed += 1;
      }
    }
  });
  const top1 = assertFinding(weak, 'benchmark-top1-below-threshold', { locale: 'en' });
  assert.match(top1.remedy, /top-1|threshold/i);
  assertFinding(weak, 'benchmark-top3-below-threshold', { locale: 'en' });

  const noCritical = validAudit((source) => {
    for (const query of source.benchmark.queries) if (query.locale === 'ar') query.critical = false;
  });
  const criticalCoverage = assertFinding(noCritical, 'benchmark-critical-coverage-missing', {
    locale: 'ar',
    critical: true,
  });
  assert.match(criticalCoverage.remedy, /critical|first/i);

  const invalid = validAudit((source) => { source.benchmark.queries[0].expected = ['ghost-article']; });
  assertFinding(invalid, 'benchmark-invalid-query');

  const missingBench = validAudit((source) => { delete source.benchmark; });
  assertFinding(missingBench, 'benchmark-missing');
});

test('benchmark: a failing critical query blocks even when aggregate rates stay high', () => {
  const failing = validAudit((source) => {
    const query = source.benchmark.queries.find((entry) => entry.critical === true && entry.locale === 'en');
    query.expected = ['backup-restore'];
  });
  assert.equal(failing.ok, false);
  const finding = assertFinding(failing, 'benchmark-critical-miss', {
    critical: true,
    locale: 'en',
    queryId: 'en-emergency-0',
  });
  assert.match(finding.remedy, /first|critical|return/i);
  assert.ok(failing.benchmark.top1Rate >= 0.95, `aggregate top-1 stays high: ${failing.benchmark.top1Rate}`);
  assert.ok(failing.benchmark.top3Rate >= 0.95, `aggregate top-3 stays high: ${failing.benchmark.top3Rate}`);
  assert.equal(failing.benchmark.critical.allTop1Hit, false);
  assert.equal(failing.benchmark.critical.total, 10);
  assert.equal(failing.benchmark.critical.top1Hit, 9);
  assert.equal(failing.benchmark.ok, false);
  assert.ok(failing.summary.criticalFindings >= 1);
  assert.ok(failing.criticalFailures.some((entry) => entry.code === 'benchmark-critical-miss'));
  assert.ok(failing.benchmark.misses.some((row) => row.id === 'en-emergency-0' && row.critical === true));
  assert.ok(failing.benchmark.critical.failures.some((row) => row.id === 'en-emergency-0'));
  // No other benchmark threshold finding: only the critical row blocks.
  assert.ok(!failing.findings.some((entry) => entry.code === 'benchmark-top1-below-threshold'));
});

test('benchmark: caller-supplied aggregate claims cannot hide a failing critical row', () => {
  const good = validAudit();
  const rows = good.benchmark.rows.map((row) => ({ ...row, top: [...row.top] }));
  const criticalIndex = rows.findIndex((row) => row.critical === true);
  assert.ok(criticalIndex >= 0);
  rows[criticalIndex].top = ['backup-restore', 'backup-restore', 'backup-restore'];
  rows[criticalIndex].top1Hit = true; // a lie; the audit must recompute from top/expected
  rows[criticalIndex].top3Hit = true;
  const lyingAggregate = {
    rows,
    top1Rate: 1,
    top3Rate: 1,
    reviewed: true,
    reviewer: 'independent-benchmark-reviewer',
    critical: { total: 10, top1Hit: 10, allTop1Hit: true },
  };
  const report = auditHelpQuality(makeValidSource(), {
    now: NOW,
    rendered: makeValidRendered(),
    benchmark: lyingAggregate,
  });
  assert.equal(report.ok, false);
  const finding = assertFinding(report, 'benchmark-critical-miss', { critical: true });
  assert.equal(finding.queryId, rows[criticalIndex].id);
  assert.equal(report.benchmark.critical.allTop1Hit, false);
  assert.equal(report.benchmark.ok, false);
  assert.ok(report.benchmark.top1Rate < 1, 'the recomputed top-1 exposes the miss despite the supplied aggregate');

  // A supplied report missing a critical row is also fatal.
  const missingRow = {
    rows: rows.filter((row) => row.id !== rows[criticalIndex].id),
    top1Rate: 1,
    top3Rate: 1,
    critical: { total: 10, top1Hit: 10, allTop1Hit: true },
  };
  const missingReport = auditHelpQuality(makeValidSource(), {
    now: NOW,
    rendered: makeValidRendered(),
    benchmark: missingRow,
  });
  assertFinding(missingReport, 'benchmark-result-missing', { critical: true });
  assert.equal(missingReport.benchmark.critical.allTop1Hit, false);
});

test('benchmark: reviewed status needs a named independent reviewer and date', () => {
  let report = validAudit((source) => { source.benchmark.reviewed = false; });
  const finding = assertFinding(report, 'benchmark-unreviewed');
  assert.match(finding.remedy, /reviewer|reviewed/i);
  assert.equal(report.benchmark.reviewed, false);
  assert.equal(report.benchmark.ok, false);

  report = validAudit((source) => { source.benchmark.reviewedBy = 'help-author'; });
  assertFinding(report, 'benchmark-self-certified');

  report = validAudit((source) => { delete source.benchmark.reviewedAt; });
  assertFinding(report, 'benchmark-self-certified');

  report = validAudit((source) => { delete source.benchmark.reviewedBy; });
  assertFinding(report, 'benchmark-self-certified');
});

// ---------------------------------------------------------------------------
// Purity, determinism and honest baseline
// ---------------------------------------------------------------------------

test('purity: the audit has no filesystem/network/process access and exports no action verb', () => {
  assert.ok(!/from\s+['"]node:/.test(MODULE_TEXT), 'no node builtin imports');
  assert.ok(!/\brequire\s*\(/.test(MODULE_TEXT));
  assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|child_process|process\.env/.test(MODULE_TEXT));
  assert.ok(!/\beval\s*\(|new Function\s*\(/.test(MODULE_TEXT));
  const imports = [...MODULE_TEXT.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(imports)], ['./helpCenter.js']);
  for (const name of Object.keys(helpQuality)) {
    assert.ok(!/dispatch|execute|invoke|trigger|submit|mutate/i.test(name), `export ${name} must not be an action`);
  }
  assert.ok(HELP_QUALITY_DIMENSIONS.includes('rtl'));
  assert.ok(HELP_QUALITY_DIMENSIONS.includes('benchmark'));
  assert.ok(HELP_RTL_LOCALES.includes('ar'));
  assert.equal(helpTextDirection('ar'), 'rtl');
  assert.equal(helpTextDirection('en'), 'ltr');
  assert.equal(helpTextDirection('ar', []), 'ltr');
  assert.equal(typeof HELP_QUALITY_POLICY.top3Rate, 'number');
});

test('baseline: the shipped unreviewed help source fails honestly, deterministically and with remedies', () => {
  const snapshot = JSON.stringify(HELP_SOURCE);
  const report = auditHelpQuality(HELP_SOURCE, { now: NOW });
  assert.equal(report.schema, HELP_QUALITY_SCHEMA);
  assert.equal(report.ok, false);
  assert.ok(report.findings.length > 0);
  assert.equal(report.summary.findings, report.findings.length);
  assert.equal(report.summary.criticalFindings, report.criticalFailures.length);
  assert.ok(report.criticalFailures.length > 0);
  assert.ok(report.findings.every((finding) => typeof finding.remedy === 'string' && finding.remedy.length > 10));
  assert.ok(report.findings.some((finding) => finding.code === 'missing-critical-verification' || finding.code === 'critical-review-missing'));
  assert.ok(report.findings.some((finding) => finding.code === 'benchmark-unreviewed'));
  // The audit computes the benchmark from source; coverage counts match the fixture query set.
  const queryCount = HELP_SOURCE.benchmark.queries.length;
  assert.equal(report.benchmark.total, queryCount);
  assert.equal(report.benchmark.rows.length, queryCount);
  const criticalQueryCount = HELP_SOURCE.benchmark.queries.filter((query) => query.critical === true).length;
  assert.equal(report.benchmark.critical.total, criticalQueryCount);
  assert.equal(report.benchmark.critical.top1Hit, criticalQueryCount);
  assert.equal(report.benchmark.critical.allTop1Hit, true);
  assert.equal(report.benchmark.top1Rate, 1);
  assert.equal(report.benchmark.top3Rate, 1);
  // Deterministic and non-mutating on the real data too.
  const again = auditHelpQuality(HELP_SOURCE, { now: NOW });
  assert.deepEqual(again, report);
  assert.equal(JSON.stringify(HELP_SOURCE), snapshot);
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
});

test('remediation: shipped metadata closes non-review findings while critical review stays pending', () => {
  const report = auditHelpQuality(HELP_SOURCE, { now: NOW });
  // Metadata remediation removes every non-review finding but never self-certifies.
  assert.equal(report.ok, false);
  assert.deepEqual(report.summary.byCode, {
    'missing-critical-verification': 18,
    'critical-review-missing': 18,
    'benchmark-unreviewed': 1,
  });
  assert.equal(report.findings.length, 37);
  assert.equal(report.criticalFailures.length, 36);
  assert.deepEqual(report.summary.byDimension, { review: 36, benchmark: 1 });
  assert.equal(report.summary.articles.total, 30);
  assert.equal(report.summary.articles.critical, 18);
  assert.equal(report.summary.articles.fullyLocalized, 30);
  assert.equal(report.summary.interactiveEntries.source, 101);

  assert.deepEqual(HELP_SOURCE.localeDirections, { en: 'ltr', ar: 'rtl' });
  assert.equal(HELP_SOURCE.helpCapability.readOnly, true);
  assert.equal(HELP_SOURCE.helpCapability.noAction, true);
  for (const article of HELP_SOURCE.articles) {
    assert.equal(article.helpCapability.readOnly, true, `${article.id} helpCapability.readOnly`);
    assert.equal(article.helpCapability.noAction, true, `${article.id} helpCapability.noAction`);
    for (const locale of HELP_SOURCE.requiredLocales) {
      assert.ok(
        article.examples.some((example) => example.locale === locale && example.synthetic === true && example.text.trim()),
        `${article.id} has a synthetic ${locale} example`,
      );
    }
  }
  assert.equal(HELP_SOURCE.interactiveEntries.length, 101);
  for (const entry of HELP_SOURCE.interactiveEntries) {
    assert.ok(entry.id && entry.helpId && entry.articleId, `${entry.id} identity`);
    assert.ok(entry.accessibleName.en.trim() && entry.accessibleName.ar.trim(), `${entry.id} localized name`);
    assert.deepEqual(entry.keyboardTrigger, ['Enter', 'Space']);
    assert.equal(entry.escapeCloses, true);
    assert.equal(entry.focusReturn, true);
    assert.equal(entry.reducedMotion, 'honor');
    assert.equal(entry.hoverOnly, false);
    assert.equal(entry.readOnly, true);
    assert.equal(entry.noAction, true);
  }

  // The review gap is preserved verbatim: nothing is verified or independently reviewed.
  for (const article of HELP_SOURCE.articles.filter((a) => a.criticalSafety === true)) {
    assert.equal(article.verifiedAt, null, `${article.id} verifiedAt stays null`);
    assert.equal(article.verifiedBaseline, null, `${article.id} verifiedBaseline stays null`);
  }
  assert.equal(HELP_SOURCE.reviewQueue.status, 'pending-independent-review');
  assert.equal(HELP_SOURCE.reviewQueue.reviewed, false);
  assert.equal(HELP_SOURCE.reviewQueue.pendingCriticalArticles.length, 18);
  assert.equal(HELP_SOURCE.benchmark.reviewed, false);
  assert.equal(HELP_SOURCE.benchmark.reviewedBy, null);
  assert.equal(HELP_SOURCE.benchmark.reviewedAt, null);
});

test('accuracy remediation: shipped claims match the opt-in executor, live-file restore, help UI state and code map', () => {
  const text = (id) => JSON.stringify(HELP_SOURCE.articles.find((article) => article.id === id).locales);
  const schedules = text('automations-and-schedules');
  assert.match(schedules, /SHALL_SCHEDULE_EXECUTOR=1/);
  assert.ok(!/no schedule executor|does not execute schedules|ليس فيه منفّذ للجداول|مش بينفّذ الجداول/i.test(schedules));
  assert.equal(HELP_SOURCE.flags.find((flag) => flag.id === 'recurring-schedules-executor').status, 'experimental');
  assert.equal(HELP_SOURCE.flags.find((flag) => flag.id === 'recurring-schedules-executor').env, 'SHALL_SCHEDULE_EXECUTOR');

  const restore = text('backup-restore');
  assert.match(restore, /Apply to live profile/);
  assert.match(restore, /never overwrites the live SQLite database/);
  assert.ok(!/never over live data/i.test(restore));

  const errors = text('errors-troubleshooting');
  assert.match(errors, /Help Center search is wired in this build/);
  assert.match(errors, /GET \/api\/v1\/help\/search/);
  assert.match(errors, /owner-only/);
  assert.match(errors, /No external search/);
  assert.ok(!/not wired into this build/i.test(errors));
  assert.ok(!/paste it into Help search/i.test(errors));

  const mapped = new Set(HELP_SOURCE.errorCodes.map((entry) => entry.code));
  for (const code of [
    'goals/approval-required', 'goals/checkpoint-unmet', 'goals/incomplete', 'goals/no-criteria',
    'goals/predecessor-incomplete', 'models/not-found', 'workspace/invalid-input',
  ]) assert.ok(mapped.has(code), `errorCodes maps ${code}`);
  for (const action of HELP_SOURCE.inventory.actions.filter((row) => row.apiOnly === true)) {
    assert.ok(action.note && /API only/.test(action.note), `${action.id} explains its API-only scope`);
  }
  assert.equal(HELP_SOURCE.inventory.actions.find((row) => row.id === 'automation.create').labels.en, 'Schedule prompt for later (API)');
});

test('invalid source: returns an invalid-source finding instead of throwing', () => {
  for (const bad of [null, undefined, {}, { articles: 'not-an-array' }]) {
    const report = auditHelpQuality(bad, { now: NOW });
    assert.equal(report.schema, HELP_QUALITY_SCHEMA);
    assert.equal(report.ok, false);
    assert.equal(report.findings[0].code, 'invalid-source');
    assert.ok(report.findings[0].remedy.length > 10);
    assert.equal(report.benchmark.ok, false);
    assert.equal(report.criticalFailures.length, 0);
  }
});
