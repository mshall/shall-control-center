// V10 H03 / H05 / H07 — independent content re-audit after SW-315 remediation.
//
// Read-only: reads docs/help/shall-help.v1.json and the shipped source text.
// No browser, no server, no network and no writes.
//
// PASS rule: this file fails if a critical or high documentation-accuracy
// defect remains in the remediated help source. Medium/low/warning findings
// stay recorded in reports/evidence/v10-h03-help-reaudit-2026-12-23.json
// (w309 F-006 / F-009 / F-010 are still open). This file never certifies
// independent review: the 18 critical articles stay pending with verifiedAt null.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

import {
  buildHelpIndex,
  searchHelp,
  benchmarkHelp,
  helpForError,
  checkHelpCoverage,
} from '../../../packages/shall-product/src/helpCenter.js';
import { auditHelpQuality } from '../../../packages/shall-product/src/helpQuality.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const HELP_PATH = 'docs/help/shall-help.v1.json';
const EVIDENCE_PATH = 'reports/evidence/v10-h03-help-reaudit-2026-12-23.json';
const HELP_TEXT = read(HELP_PATH);
const HELP = JSON.parse(HELP_TEXT);
const HELP_SHA256 = createHash('sha256').update(HELP_TEXT, 'utf8').digest('hex');
const NOW = '2026-12-23T00:00:00Z';

const REQUIRED_ARTICLE_IDS = [
  'launch-close-quit', 'emergency-stop', 'queue-actions', 'steer-and-delivery-lifecycle',
  'goals-pause-resume-delete', 'full-admin-access', 'models-privacy-budget',
  'plugin-permissions-oauth', 'workspace-deletion', 'backup-restore',
  'remote-device-loss', 'errors-troubleshooting', 'home-and-chat', 'code-game-files',
  'knowledge-and-memory', 'backlog-progress-actions', 'missions-lifecycle',
  'agents-and-artifacts', 'automations-and-schedules', 'plugin-update-rollback',
  'workspace-create', 'model-discovery', 'goal-create-verify',
  'release-provenance', 'context-quality', 'project-health',
  'workspace-tree', 'rich-responses', 'account-security', 'power-recovery',
];

// Every article/section pair is visited through this enumeration: 30 articles x
// 2 required locales = 320 localized sections (160 en + 160 ar).
const LOCALIZED_SECTIONS = [];
for (const article of HELP.articles) {
  for (const locale of ['en', 'ar']) {
    const body = article.locales?.[locale]?.body ?? [];
    for (const section of body) LOCALIZED_SECTIONS.push({ article, locale, section });
  }
}

function readSourceTree(relDir) {
  let out = '';
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); }
      else if (/\.(?:js|mjs|sql)$/.test(entry.name)) out += '\n' + readFileSync(full, 'utf8');
    }
  };
  walk(path.join(ROOT, relDir));
  return out;
}

function decodeEntities(value) {
  return value
    .replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

// Bidi isolates added by SW-315 wrap technical identifiers; strip them so exact
// identifier probes work in Arabic text without changing meaning.
const plain = (value) => String(value).replace(/[\u2066\u2067\u2068\u2069\u200e\u200f]/g, '');

const APP_SRC = readSourceTree('apps/local-runtime/src');
const PRODUCT_SRC = readSourceTree('packages/shall-product/src');
const RUNTIME_SOURCE = APP_SRC + '\n' + PRODUCT_SRC;
const CLIENT_SOURCE = decodeEntities(
  read('apps/local-runtime/src/v3-client.js') + '\n' + read('apps/local-runtime/src/v3-shell.js'),
).toLowerCase();
const ARABIC = /[\u0600-\u06FF]/;
const countArabic = (value) => (value.match(/[\u0600-\u06FF]/g) || []).length;
const ARTICLE_BODY_TEXT = HELP.articles.flatMap((article) =>
  ['en', 'ar'].flatMap((locale) => [
    article.locales[locale].title,
    ...article.locales[locale].headings,
    ...article.locales[locale].body.map((section) => section.text),
  ]),
).join('\n');

function articleById(id) {
  const article = HELP.articles.find((row) => row.id === id);
  assert.ok(article, `missing article ${id}`);
  return article;
}

function sectionText(articleId, locale, sectionId) {
  const article = articleById(articleId);
  const section = article.locales[locale].body.find((row) => row.id === sectionId);
  assert.ok(section, `missing section ${articleId}/${locale}/${sectionId}`);
  return plain(section.text);
}

function articleText(article, locale) {
  return plain(article.locales[locale].body.map((section) => section.text).join('\n'));
}

function viewMetaKeys(source) {
  const block = source.match(/const VIEW_META = \{([\s\S]*?)\n\};/);
  assert.ok(block, 'VIEW_META block not found in v3-client.js');
  const keys = [];
  for (const line of block[1].split('\n')) {
    const match = line.match(/^\s{2}(?:'([a-z0-9-]+)'|([a-z0-9-]+)):\s*\[/);
    if (match) keys.push(match[1] || match[2]);
  }
  return keys;
}

// ---------------------------------------------------------------------------
// 1. Corpus + exact en/ar parity + translation scan
// ---------------------------------------------------------------------------

test('re-audit corpus: v1.4.6 has 30 articles, 18 critical, 160 en + 160 ar sections, 72 errorCodes and 262 queries', () => {
  assert.equal(HELP.schema, 'shall.help.source.v1');
  assert.equal(HELP.version, '1.4.6');
  assert.deepEqual(HELP.locales, ['en', 'ar']);
  assert.deepEqual(HELP.requiredLocales, ['en', 'ar']);
  assert.equal(HELP.articles.length, 30);
  assert.deepEqual(HELP.articles.map((article) => article.id).sort(), [...REQUIRED_ARTICLE_IDS].sort());
  assert.equal(new Set(HELP.articles.map((article) => article.id)).size, 30);
  assert.equal(HELP.articles.filter((article) => article.criticalSafety === true).length, 18);
  assert.equal(LOCALIZED_SECTIONS.filter((row) => row.locale === 'en').length, 160);
  assert.equal(LOCALIZED_SECTIONS.filter((row) => row.locale === 'ar').length, 160);
  assert.equal(LOCALIZED_SECTIONS.length, 320);
  assert.equal(new Set(LOCALIZED_SECTIONS.map((row) => `${row.article.id}:${row.locale}:${row.section.id}`)).size, 320);
  assert.equal(HELP.errorCodes.length, 72);
  assert.equal(HELP.flags.length, 20);
  assert.equal(HELP.inventory.screens.length, 27);
  assert.equal(HELP.inventory.actions.length, 80);
  assert.equal(HELP.benchmark.queries.length, 262);
  assert.equal(HELP.benchmark.queries.filter((query) => query.locale === 'en').length, 130);
  assert.equal(HELP.benchmark.queries.filter((query) => query.locale === 'ar').length, 132);
  assert.equal(HELP.benchmark.queries.filter((query) => query.critical === true).length, 30);
  assert.equal(HELP.interactiveEntries.length, 101);
  assert.equal(HELP.articles.reduce((total, article) => total + (article.examples?.length ?? 0), 0), 60);
  assert.ok(HELP.articles.every((article) => article.examples?.length === 2));
});

test('all 320 localized sections are translated and exact en/ar parity holds (locale set, titles, headings, anchors, ids)', () => {
  for (const article of HELP.articles) {
    assert.deepEqual(Object.keys(article.locales).sort(), ['ar', 'en'], `${article.id} locale keys`);
    const en = article.locales.en;
    const ar = article.locales.ar;
    assert.equal(en.locale, 'en', `${article.id} en.locale`);
    assert.equal(ar.locale, 'ar', `${article.id} ar.locale`);
    for (const [locale, loc] of [['en', en], ['ar', ar]]) {
      assert.ok(typeof loc.title === 'string' && loc.title.trim().length > 0, `${article.id} ${locale} title`);
      assert.ok(Array.isArray(loc.headings), `${article.id} ${locale} headings array`);
      assert.ok(Array.isArray(loc.body) && loc.body.length > 0, `${article.id} ${locale} body`);
      assert.deepEqual(loc.headings, loc.body.map((section) => section.heading), `${article.id} ${locale} heading/body parity`);
      assert.equal(new Set(loc.body.map((section) => section.id)).size, loc.body.length, `${article.id} ${locale} duplicate section id`);
      for (const section of loc.body) {
        assert.ok(typeof section.id === 'string' && /^[a-z0-9-]+$/.test(section.id), `${article.id} ${locale} section id ${section.id}`);
        assert.ok(typeof section.heading === 'string' && section.heading.trim().length > 0, `${article.id} ${locale} ${section.id} heading`);
        assert.ok(typeof section.text === 'string' && section.text.trim().length > 0, `${article.id} ${locale} ${section.id} text`);
      }
    }
    assert.equal(en.body.length, ar.body.length, `${article.id} en/ar section count`);
    assert.deepEqual(en.body.map((section) => section.id), ar.body.map((section) => section.id), `${article.id} en/ar section ids`);
    assert.equal(en.body.length, article.anchors.length, `${article.id} anchor count`);
    assert.deepEqual(article.anchors, en.body.map((section) => section.id), `${article.id} anchors == en section ids`);
    assert.equal(new Set(article.anchors).size, article.anchors.length, `${article.id} duplicate anchors`);
    assert.ok(Array.isArray(article.aliases?.en) && article.aliases.en.length > 0, `${article.id} en aliases`);
    assert.ok(Array.isArray(article.aliases?.ar) && article.aliases.ar.length > 0, `${article.id} ar aliases`);
    assert.ok(HELP.categories[article.category], `${article.id} category ${article.category} must exist`);
    assert.ok(ARABIC.test(ar.title), `${article.id} Arabic title must be Arabic`);
    for (let i = 0; i < en.body.length; i += 1) {
      const e = en.body[i];
      const a = ar.body[i];
      assert.equal(a.id, e.id, `${article.id} section id order at index ${i}`);
      assert.notEqual(a.text, e.text, `${article.id}/${a.id} Arabic body is identical to English (untranslated)`);
      assert.ok(countArabic(a.text) >= 20, `${article.id}/${a.id} Arabic body has too little Arabic text (untranslated)`);
      if (!ARABIC.test(a.heading)) {
        // A product/UI label may stay in English only when it is the exact same label.
        assert.equal(a.heading, e.heading, `${article.id}/${a.id} Arabic heading missing and not an exact UI label`);
      }
    }
    for (const example of article.examples ?? []) {
      assert.equal(example.synthetic, true, `${article.id} example ${example.id} must be synthetic`);
      assert.ok(typeof example.text === 'string' && example.text.trim().length > 0, `${article.id} example ${example.id} text`);
      if (example.locale === 'ar') assert.ok(countArabic(example.text) >= 5, `${article.id} example ${example.id} has no Arabic text`);
    }
    assert.deepEqual(
      (article.examples ?? []).map((example) => example.locale).sort(),
      ['ar', 'en'],
      `${article.id} needs one en and one ar example`,
    );
  }

  // Every required-locale metadata field that the articles point at is also bilingual.
  assert.equal(HELP.defaultLocale, 'en');
  assert.equal(HELP.fallbackLocale, 'en');
  assert.deepEqual(Object.keys(HELP.localeDirections).sort(), ['ar', 'en']);
  assert.equal(HELP.localeDirections.en, 'ltr');
  assert.equal(HELP.localeDirections.ar, 'rtl');
  assert.equal(HELP.helpCapability.readOnly, true);
  assert.equal(HELP.helpCapability.noAction, true);
  for (const locale of ['en', 'ar']) assert.ok(HELP.localeNames[locale], `localeNames.${locale}`);
  assert.ok(ARABIC.test(HELP.localeNames.ar));
  for (const code of HELP.errorCodes) {
    for (const locale of ['en', 'ar']) {
      assert.ok(typeof code.summary?.[locale] === 'string' && code.summary[locale].trim().length > 0, `errorCode ${code.code} summary.${locale}`);
    }
    assert.ok(ARABIC.test(code.summary.ar), `errorCode ${code.code} Arabic summary`);
  }
  for (const flag of HELP.flags) {
    for (const locale of ['en', 'ar']) assert.ok(typeof flag.label?.[locale] === 'string' && flag.label[locale].trim(), `flag ${flag.id} ${locale}`);
    assert.ok(ARABIC.test(flag.label.ar), `flag ${flag.id} Arabic label`);
    assert.ok(HELP.articles.some((article) => article.id === flag.articleId), `flag ${flag.id} article`);
    assert.ok(articleById(flag.articleId).anchors.includes(flag.anchor), `flag ${flag.id} anchor`);
  }
  for (const [id, label] of Object.entries(HELP.categories)) {
    for (const locale of ['en', 'ar']) assert.ok(typeof label[locale] === 'string' && label[locale].trim(), `category ${id} ${locale}`);
    assert.ok(ARABIC.test(label.ar), `category ${id} Arabic label`);
  }
  for (const [id, label] of Object.entries(HELP.statusLabels)) {
    for (const locale of ['en', 'ar']) assert.ok(typeof label[locale] === 'string' && label[locale].trim(), `status ${id} ${locale}`);
    assert.ok(ARABIC.test(label.ar), `status ${id} Arabic label`);
  }
  for (const row of [...HELP.inventory.screens, ...HELP.inventory.actions]) {
    for (const locale of ['en', 'ar']) assert.ok(typeof row.labels?.[locale] === 'string' && row.labels[locale].trim(), `inventory ${row.id} ${locale}`);
    assert.ok(ARABIC.test(row.labels.ar), `inventory ${row.id} Arabic label`);
  }
  for (const entry of HELP.interactiveEntries) {
    for (const locale of ['en', 'ar']) assert.ok(entry.accessibleName?.[locale]?.trim(), `interactiveEntry ${entry.id} ${locale}`);
    assert.ok(ARABIC.test(entry.accessibleName.ar), `interactiveEntry ${entry.id} Arabic accessibleName`);
    assert.ok(articleById(entry.articleId).anchors.includes(entry.anchor), `interactiveEntry ${entry.id} unresolved anchor`);
    assert.equal(entry.readOnly, true);
    assert.equal(entry.noAction, true);
  }
});

// ---------------------------------------------------------------------------
// 2. Secrets, placeholders, real data across all 320 sections
// ---------------------------------------------------------------------------

test('all 320 sections and the whole help source are free of secrets, personal paths, URLs, emails and Kiorly/patient content', () => {
  const rules = [
    ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
    ['aws-access-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
    ['github-token', /\bgh[pousr]_[A-Za-z0-9_]{36,}\b/],
    ['slack-token', /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/],
    ['google-api-key', /\bAIza[0-9A-Za-z_-]{35}\b/],
    ['openai-style-key', /\bsk-[A-Za-z0-9_-]{32,}\b/],
    ['bearer-token', /Authorization\s*[:=]\s*['"]Bearer\s+[A-Za-z0-9._-]{24,}/i],
    ['email', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/],
    ['url', /https?:\/\//],
    ['absolute-path', /(?:^|[\s"'])\/(?:Users|home|private|tmp|var\/folders)\//],
    ['windows-path', /[A-Za-z]:\\/],
    ['long-hex', /[A-Fa-f0-9]{40,}/],
  ];
  assert.equal(LOCALIZED_SECTIONS.length, 320);
  for (const [name, regex] of rules) assert.equal(regex.test(HELP_TEXT), false, `secret/content rule ${name} matched help source`);
  for (const term of ['Kiorly', 'patient', 'Clinic', 'Ahmed', 'Aesthetics', 'iCloud']) {
    assert.equal(new RegExp(term, 'i').test(HELP_TEXT), false, `real-content term ${term} found in help source`);
  }
  // Only loopback addresses are allowed in the help source (127.0.0.1).
  assert.deepEqual([...new Set(HELP_TEXT.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || [])], ['127.0.0.1']);
  // Scan every visited section separately too, so the 320-section traversal is real.
  for (const { article, locale, section } of LOCALIZED_SECTIONS) {
    const text = `${section.heading}\n${section.text}`;
    for (const [name, regex] of rules) assert.equal(regex.test(text), false, `${article.id}/${locale}/${section.id} matched ${name}`);
    for (const term of ['Kiorly', 'patient', 'Clinic', 'Ahmed', 'Aesthetics', 'iCloud']) {
      assert.equal(new RegExp(term, 'i').test(text), false, `${article.id}/${locale}/${section.id} contains ${term}`);
    }
  }
});

test('no placeholder, TODO, TBD, N/A or replacement-character text in any of the 320 sections', () => {
  const placeholder = /\b(?:TODO|TBD|FIXME|lorem ipsum|placeholder|coming soon|TBA)\b/i;
  for (const { article, locale, section } of LOCALIZED_SECTIONS) {
    const text = `${section.heading}\n${section.text}`;
    assert.equal(placeholder.test(text), false, `${article.id}/${locale}/${section.id} placeholder text`);
    assert.equal(/N\/A/.test(text), false, `${article.id}/${locale}/${section.id} N/A placeholder`);
    assert.equal(/\uFFFD/.test(text), false, `${article.id}/${locale}/${section.id} replacement character`);
  }
});

// ---------------------------------------------------------------------------
// 3. Pending review stays pending; coverage gate numbers
// ---------------------------------------------------------------------------

test('no self-certification: 18 critical articles stay pending review and benchmark stays unreviewed', () => {
  assert.equal(HELP.reviewed, false);
  assert.equal(HELP.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(HELP.reviewQueue.status, 'pending-independent-review');
  assert.equal(HELP.reviewQueue.reviewed, false);
  assert.equal(HELP.reviewQueue.pendingArticles.length, 30);
  assert.equal(HELP.reviewQueue.pendingCriticalArticles.length, 18);
  assert.equal(HELP.benchmark.reviewed, false);
  assert.equal(HELP.benchmark.reviewedBy, null);
  assert.equal(HELP.benchmark.reviewedAt, null);
  assert.equal(HELP.benchmark.status, 'provisional-fixture-benchmark');
  for (const article of HELP.articles) {
    assert.equal(article.verifiedAt, null, `${article.id} must not self-verify`);
    assert.equal(article.verifiedBaseline, null, `${article.id} must not self-verify`);
    assert.equal(article.sourceStatus, 'baseline-authored-unreviewed', `${article.id} sourceStatus`);
  }
  const critical = HELP.articles.filter((article) => article.criticalSafety === true);
  assert.equal(critical.length, 18);
  assert.ok(critical.every((article) => article.verifiedAt === null && article.verifiedBaseline === null));
});

test('coverage gate stays RED only for the 18 critical articles; screens 27/27 and actions 80/80 stay mapped', () => {
  const report = checkHelpCoverage(HELP, { now: NOW });
  assert.equal(report.ok, false, 'coverage gate must stay RED; critical articles are not independently reviewed');
  assert.equal(report.summary.articles.total, 30);
  assert.equal(report.summary.articles.critical, 18);
  assert.equal(report.summary.articles.fullyLocalized, 30);
  assert.equal(report.summary.screens.total, 27);
  assert.equal(report.summary.screens.mapped, 27);
  assert.equal(report.summary.screens.missing, 0);
  assert.equal(report.summary.actions.total, 80);
  assert.equal(report.summary.actions.mapped, 80);
  assert.equal(report.summary.actions.missing, 0);
  assert.equal(report.summary.errorCodes.total, 72);
  assert.equal(report.summary.flags.total, 20);
  assert.equal(report.summary.failures, 18);
  assert.deepEqual(report.summary.byCode, { 'missing-critical-verification': 18 });
  assert.equal(report.failures.length, 18);
  assert.ok(report.failures.every((failure) => failure.code === 'missing-critical-verification'));
  assert.deepEqual(
    report.failures.map((failure) => failure.articleId).sort(),
    HELP.articles.filter((article) => article.criticalSafety === true).map((article) => article.id).sort(),
  );
});

test('helpQuality audit after remediation: only review/benchmark findings remain (37 findings, 36 gate failures)', () => {
  const audit = auditHelpQuality(HELP, { now: NOW });
  assert.equal(audit.ok, false, 'quality audit must stay RED until independent review exists');
  assert.equal(audit.findings.length, 37);
  assert.equal(audit.summary.findings, 37);
  assert.equal(audit.summary.criticalFindings, 36);
  assert.deepEqual(audit.summary.byCode, {
    'missing-critical-verification': 18,
    'critical-review-missing': 18,
    'benchmark-unreviewed': 1,
  });
  assert.equal(audit.summary.byDimension.review, 36);
  assert.equal(audit.summary.byDimension.benchmark, 1);
  assert.equal(audit.summary.articles.total, 30);
  assert.equal(audit.summary.articles.critical, 18);
  assert.equal(audit.summary.articles.fullyLocalized, 30);
  assert.equal(audit.summary.articles.criticalWithIndependentReview, 0);
  assert.equal(audit.summary.missingTranslations, 0);
  assert.deepEqual(audit.summary.interactiveEntries, { source: 101, rendered: 0 });
  assert.equal(audit.summary.benchmark.total, 262);
  assert.equal(audit.summary.benchmark.top1Rate, 1);
  assert.equal(audit.summary.benchmark.top3Rate, 1);
  assert.equal(audit.summary.benchmark.criticalTotal, 30);
  assert.equal(audit.summary.benchmark.criticalTop1Hit, 30);
  assert.equal(audit.summary.benchmark.criticalAllTop1Hit, true);
  const allowed = new Set(['missing-critical-verification', 'critical-review-missing', 'benchmark-unreviewed']);
  assert.ok(audit.findings.every((finding) => allowed.has(finding.code)), 'new content/rtl/accessibility/capability findings appeared after remediation');
  assert.ok(!audit.findings.some((finding) => ['rtl', 'content', 'accessibility', 'capability'].includes(finding.dimension)));
});

// ---------------------------------------------------------------------------
// 4. F-001 — opt-in schedule executor, both locales, flag and inventory note
// ---------------------------------------------------------------------------

test('F-001 re-audit: en+ar schedules/recovery and flag/inventory now describe the opt-in default-off ScheduleExecutor', () => {
  const article = articleById('automations-and-schedules');
  const scheduleEn = sectionText('automations-and-schedules', 'en', 'schedules');
  const recoveryEn = sectionText('automations-and-schedules', 'en', 'recovery');
  const scheduleAr = sectionText('automations-and-schedules', 'ar', 'schedules');
  const recoveryAr = sectionText('automations-and-schedules', 'ar', 'recovery');

  for (const term of ['opt-in', 'off by default', 'SHALL_SCHEDULE_EXECUTOR=1', 'requires_approval=0', 'external_write', 'no UI toggle']) {
    assert.ok(scheduleEn.includes(term), `en schedules missing "${term}"`);
  }
  for (const term of ['opt-in', 'off by default', 'SHALL_SCHEDULE_EXECUTOR=1', 'external_write', 'no UI toggle', 'safe queued runs']) {
    assert.ok(recoveryEn.includes(term), `en recovery missing "${term}"`);
  }
  assert.ok(/owner approval/i.test(scheduleEn), 'en schedules missing explicit owner approval');
  assert.ok(/pending explicit approval/i.test(recoveryEn), 'en recovery missing pending explicit approval');
  assert.ok(scheduleEn.includes('existing schedule timer'), 'en schedules must place the tick on the existing timer');
  for (const term of ['opt-in', 'معطّل افتراضيًا', 'SHALL_SCHEDULE_EXECUTOR=1', 'external_write', 'toggle', 'requires_approval']) {
    assert.ok(scheduleAr.includes(term), `ar schedules missing "${term}"`);
  }
  for (const term of ['opt-in', 'معطّل افتراضيًا', 'SHALL_SCHEDULE_EXECUTOR=1', 'external_write', 'toggle', 'queued']) {
    assert.ok(recoveryAr.includes(term), `ar recovery missing "${term}"`);
  }
  assert.ok(recoveryAr.includes('لحد موافقة صريحة'), 'ar recovery missing explicit approval wording');
  for (const text of [scheduleEn, recoveryEn, scheduleAr, recoveryAr]) {
    assert.equal(/no schedule executor|does not execute schedules|ليس فيه منفّذ للجداول|مش بينفّذ الجداول/i.test(text), false, 'stale false schedule-executor claim is still present');
  }
  assert.ok(article.locales.en.body.some((section) => section.id === 'schedules'), 'schedules section exists');

  const flag = HELP.flags.find((row) => row.id === 'recurring-schedules-executor');
  assert.ok(flag, 'recurring-schedules-executor flag exists');
  assert.equal(flag.status, 'experimental');
  assert.equal(flag.env, 'SHALL_SCHEDULE_EXECUTOR');
  assert.equal(flag.articleId, 'automations-and-schedules');
  assert.equal(flag.anchor, 'schedules');
  assert.match(flag.label.en, /opt-in/i);
  assert.match(flag.label.en, /default off/i);
  assert.match(flag.label.ar, /اختياري|opt-in/i);

  const action = HELP.inventory.actions.find((row) => row.id === 'schedules.create');
  assert.ok(action, 'schedules.create inventory action exists');
  assert.equal(action.availability, 'experimental');
  assert.match(action.note, /ScheduleExecutor exists but is opt-in/i);
  assert.match(action.note, /default OFF/i);
  assert.match(action.note, /SHALL_SCHEDULE_EXECUTOR=1/);
  assert.match(action.note, /no UI toggle/i);
  assert.match(action.note, /no webhook field/i);
  assert.doesNotMatch(action.note, /No schedule executor/i);

  // Runtime facts this help text must continue to match.
  assert.match(APP_SRC, /import \{ ScheduleExecutor \} from '\.\/scheduleExecutor\.js'/);
  assert.match(APP_SRC, /new ScheduleExecutor\(/);
  assert.match(APP_SRC, /scheduleExecutor\.tick\(\)/);
  assert.match(APP_SRC, /SHALL_SCHEDULE_EXECUTOR === '1'/);
  const executor = read('apps/local-runtime/src/scheduleExecutor.js');
  // w741: a requires_approval=1 run is eligible only through the single-use
  // owner approval admission marker; unflagged external_write runs stay withheld.
  assert.ok(executor.includes("WHERE r.status = 'queued'"));
  assert.ok(executor.includes("(r.requires_approval = 0 AND s.action_safety = 'safe')"));
  assert.ok(executor.includes("r.requires_approval = 1 AND EXISTS"));
  assert.ok(executor.includes("e.run_id = r.id AND e.type = ?"));
  assert.ok(executor.includes("s.deleted_at IS NULL AND s.state = 'active'"));
  assert.ok(executor.includes("else if (schedule.action_safety !== 'safe')"));
});

// ---------------------------------------------------------------------------
// 5. F-002 — wired Help Center runtime/UI is verified and claimed accurately
// ---------------------------------------------------------------------------

test('F-002 re-audit: Help Center runtime/UI exists and docs claim the wired owner-only in-app search accurately', () => {
  // The w324 runtime route and the w330 Help Center UI are now actually wired.
  // Verify that premise instead of the old "no helpCenter/helpUiController" one.
  const helpRuntime = read('apps/local-runtime/src/helpRuntime.js');
  assert.match(helpRuntime, /app\.get\('\/api\/v1\/help\/search'/, 'help runtime must expose GET /api/v1/help/search');
  assert.match(APP_SRC, /import \{ createHelpRuntime, registerHelpRoutes \} from '\.\/helpRuntime\.js'/);
  assert.match(APP_SRC, /path === '\/api\/v1\/help' \|\| path\.startsWith\('\/api\/v1\/help\/'\)/);
  assert.match(APP_SRC, /if \(read && authIsInstanceOwner\(ctx\)\) return null;/);
  assert.match(APP_SRC, /help is read-only and restricted to the instance owner/);

  // Help Center UI has all openers plus palette and F1, and uses the local
  // owner-only search route with the 403 owner-only fail-closed message.
  assert.match(CLIENT_SOURCE, /function openhelpcenter\(/);
  for (const id of ['v3-help-open-header', 'v3-help-open-nav', 'v3-help-open-footer']) {
    assert.ok(CLIENT_SOURCE.includes(id), `Help Center opener ${id} missing`);
  }
  assert.ok(CLIENT_SOURCE.includes('help center — local read-only guide (f1)'), 'command palette Help Center entry missing');
  assert.ok(CLIENT_SOURCE.includes("if (e.key === 'f1')"), 'F1 handler missing');
  assert.ok(CLIENT_SOURCE.includes('/api/v1/help/search?${params.tostring()}'), 'Help search UI must call GET /api/v1/help/search');
  assert.ok(CLIENT_SOURCE.includes('only the instance owner can read help on this runtime'), 'owner-only UI message missing');

  const howEn = sectionText('errors-troubleshooting', 'en', 'how');
  const howAr = sectionText('errors-troubleshooting', 'ar', 'how');
  const noResultsEn = sectionText('errors-troubleshooting', 'en', 'no-results');
  const noResultsAr = sectionText('errors-troubleshooting', 'ar', 'no-results');
  const privacyEn = sectionText('models-privacy-budget', 'en', 'privacy');
  const privacyAr = sectionText('models-privacy-budget', 'ar', 'privacy');

  // en + ar claims: in-app Help Center, openers, owner-only local search route,
  // no external search, and an explicit not-offline-packaged boundary.
  for (const term of ['Help Center', 'header', 'sidebar', 'command palette', 'F1', 'GET /api/v1/help/search', 'owner-only', 'no external search', 'not offline-packaged']) {
    assert.ok(howEn.includes(term), `en how missing "${term}"`);
  }
  for (const term of ['مركز المساعدة', 'الهيدر', 'السايدبار', 'command palette', 'F1', 'GET /api/v1/help/search', 'للمالك فقط', 'بحث خارجي', 'offline-packaged']) {
    assert.ok(howAr.includes(term), `ar how missing "${term}"`);
  }
  for (const term of ['wired in this build', 'owner-only', 'GET /api/v1/help/search', 'No external search', 'recovery suggestions']) {
    assert.ok(noResultsEn.includes(term), `en no-results missing "${term}"`);
  }
  for (const term of ['موصول في الإصدار ده', 'للمالك فقط', 'GET /api/v1/help/search', 'مفيش بحث خارجي', 'اقتراحات التعافي']) {
    assert.ok(noResultsAr.includes(term), `ar no-results missing "${term}"`);
  }
  for (const term of ['in-app and local-only', 'instance owner', 'owner-only', 'GET /api/v1/help/search', 'no external search', 'not offline-packaged']) {
    assert.ok(privacyEn.includes(term), `en privacy missing "${term}"`);
  }
  for (const term of ['داخل التطبيق', 'للمالك فقط', 'GET /api/v1/help/search', 'مفيش بحث خارجي', 'offline-packaged', 'مش بيقرأ محتوى مساحة العمل']) {
    assert.ok(privacyAr.includes(term), `ar privacy missing "${term}"`);
  }
  assert.equal(articleById('errors-troubleshooting').locales.en.headings[4], 'When Help search finds no results');
  assert.equal(articleById('errors-troubleshooting').locales.ar.headings[4], 'لما بحث المساعدة ما يلاقيش نتائج');

  // The old "not wired / not in this build / pure core only / wiring pending"
  // claims must be gone from the whole help source, in both languages.
  for (const stale of [
    'not wired into this build',
    'search UI not in this build yet',
    'no Help search UI is wired',
    'pure offline core only',
    'Help Center UI wiring pending',
    'there is no Help Center or Help search screen',
    'مش موصولة بالإصدار ده',
    'البحث لسه مش في الإصدار ده',
    'مش موجود في الإصدار ده لسه',
    'مفيش واجهة بحث مساعدة موصولة',
    'نواة محلية offline فقط',
  ]) {
    assert.equal(HELP_TEXT.includes(stale), false, `stale Help-search UI claim remains: ${stale}`);
  }

  // The old pre-wiring instructions/claims must stay gone.
  const oldClaims = [
    'paste it into Help search',
    'If Help search finds nothing',
    'locale filter',
    'the help search or UI',
    'في بحث المساعدة',
    'بحث المساعدة مالاقاش',
    'فلتر اللغة',
    'المواضيع المقترحة',
  ];
  for (const claim of oldClaims) assert.equal(ARTICLE_BODY_TEXT.includes(claim), false, `stale help-search UI claim remains: ${claim}`);
  const inventoryRow = HELP.inventory.actions.find((row) => row.id === 'help.search-error');
  assert.ok(inventoryRow, 'help.search-error inventory row exists');
  assert.equal(inventoryRow.availability, 'experimental');
  assert.match(inventoryRow.note, /Help Center UI is wired/);
  assert.match(inventoryRow.note, /GET \/api\/v1\/help\/search/);
  assert.match(inventoryRow.note, /owner-only/);
  assert.match(inventoryRow.note, /no external search/i);
  assert.match(inventoryRow.note, /not offline-packaged/);
  assert.doesNotMatch(inventoryRow.note, /wiring pending/i);
});

// ---------------------------------------------------------------------------
// 6. F-003 — staged live-profile restore described accurately
// ---------------------------------------------------------------------------

test('F-003 re-audit: backup restore en+ar documents the two-confirmation live-profile file apply and live SQLite refusal', () => {
  const restoreEn = sectionText('backup-restore', 'en', 'restore');
  const limitsEn = sectionText('backup-restore', 'en', 'limits');
  const restoreAr = sectionText('backup-restore', 'ar', 'restore');
  const limitsAr = sectionText('backup-restore', 'ar', 'limits');

  for (const term of ['Apply to live profile…', 'allow-listed profile files', 'live SQLite database', 'virtual snapshot entries']) {
    assert.ok(restoreEn.includes(term), `en restore missing "${term}"`);
  }
  for (const term of ['live-profile apply', 'profile files only', 'live SQLite database', 'virtual snapshot entries']) {
    assert.ok(limitsEn.includes(term), `en limits missing "${term}"`);
  }
  assert.ok(/two confirmations/i.test(restoreEn), 'en restore must say two confirmations');
  assert.ok(/never overwrites/i.test(restoreEn), 'en restore must say the live SQLite database is never overwritten');
  assert.ok(/refuses virtual snapshot entries/i.test(restoreEn), 'en restore must say virtual snapshot entries are refused');
  assert.ok(/never overwrites/i.test(limitsEn), 'en limits must say the live SQLite database is never overwritten');
  assert.ok(/empty, isolated profile/i.test(restoreEn), 'en restore must keep the isolated-profile recommendation');
  for (const term of ['Apply to live profile…', 'ملفات البروفايل المسموح بها', 'قاعدة SQLite الحية', 'اللقطة الافتراضية']) {
    assert.ok(restoreAr.includes(term), `ar restore missing "${term}"`);
  }
  for (const term of ['ملفات البروفايل المسموح بها', 'قاعدة SQLite الحية', 'اللقطة الافتراضية']) {
    assert.ok(limitsAr.includes(term), `ar limits missing "${term}"`);
  }
  assert.ok(restoreAr.includes('بتأكيدين'), 'ar restore must say two confirmations');
  assert.ok(/عمره ما بيكتب فوق قاعدة SQLite الحية/.test(restoreAr), 'ar restore must say the live SQLite database is never overwritten');

  // Old F-003 wording must be gone (en + ar).
  for (const claim of [
    'never over live data',
    'This is not an in-place restore',
    'Restore-in-place and rollback',
    'عمره ما يكون فوق البيانات الحية',
    'دي مش استعادة في المكان',
    'الاستعادة في المكان والتراجع',
  ]) {
    assert.equal(ARTICLE_BODY_TEXT.includes(claim), false, `stale live-restore claim remains: ${claim}`);
  }

  // Source facts the rewritten help must match.
  const backup = read('apps/local-runtime/src/v7ContextBackup.js');
  assert.ok(backup.includes("target !== 'restore-dir' && target !== 'live'"));
  assert.ok(backup.includes('v7/backup/virtual-file-not-live'));
  assert.ok(backup.includes('v7/backup/live-database-refused'));
  assert.ok(backup.includes('function livePathForLogical'));
  assert.match(CLIENT_SOURCE, /apply to live profile…/);
  assert.ok((read('apps/local-runtime/src/v3-client.js').match(/confirm\(`/g) || []).length >= 2, 'live apply needs two confirmations in the client');
});

// ---------------------------------------------------------------------------
// 7. F-004 — seven previously unmapped error codes now resolve
// ---------------------------------------------------------------------------

const NEW_ERROR_CODES = Object.freeze({
  'goals/approval-required': ['goal-create-verify', 'complete'],
  'goals/checkpoint-unmet': ['goal-create-verify', 'complete'],
  'goals/incomplete': ['goal-create-verify', 'complete'],
  'goals/no-criteria': ['goal-create-verify', 'complete'],
  'goals/predecessor-incomplete': ['goal-create-verify', 'complete'],
  'models/not-found': ['model-discovery', 'recovery'],
  'workspace/invalid-input': ['workspace-create', 'guards'],
});

// Slash pairs that are ordinary English/Arabic prose or paths, not error codes.
const PROSE_SLASH_TOKENS = new Set([
  'aseline/current', 'attempts/corrections', 'baseline/current', 'daily/weekly', 'date/time',
  'enable/disable', 'enabled/disabled', 'enabled/selected', 'execute/autonomous', 'export/import',
  'health/status', 'mode/category', 'once/skip', 'owner/global', 'project/category',
  'project/workspace', 'read/plan', 'retry/pause', 'safe/external', 'skip/queue',
]);

test('F-004 re-audit: all seven previously unmapped error codes now resolve via helpForError in en+ar', () => {
  const index = buildHelpIndex(HELP);
  for (const [code, [articleId, anchor]] of Object.entries(NEW_ERROR_CODES)) {
    const row = HELP.errorCodes.find((entry) => entry.code === code);
    assert.ok(row, `missing help.errorCodes row for ${code}`);
    assert.equal(row.articleId, articleId, `${code} article`);
    assert.equal(row.anchor, anchor, `${code} anchor`);
    assert.ok(row.summary.en.trim().length > 0 && row.summary.ar.trim().length > 0, `${code} bilingual summary`);
    for (const locale of ['en', 'ar']) {
      const resolved = helpForError(index, code, locale);
      assert.ok(resolved, `helpForError(${code}, ${locale}) returned null`);
      assert.equal(resolved.code, code);
      assert.equal(resolved.articleId, articleId);
      assert.equal(resolved.anchor, anchor);
      assert.ok(resolved.summary.trim().length > 0);
    }
  }

  // Every mapped code resolves and exists in runtime source.
  for (const row of HELP.errorCodes) {
    assert.ok(RUNTIME_SOURCE.includes(row.code), `mapped error code ${row.code} not found in runtime source`);
    assert.ok(helpForError(index, row.code, 'en'), `helpForError(${row.code}, en) returned null`);
    assert.ok(helpForError(index, row.code, 'ar'), `helpForError(${row.code}, ar) returned null`);
  }

  // Any code-like token in the 320 sections must now have a lookup row.
  const codeSet = new Set(HELP.errorCodes.map((row) => row.code));
  const used = new Set();
  for (const { section } of LOCALIZED_SECTIONS) {
    const text = section.text.replace(/\/api\/v1\/[^\s;,.)]+/g, ' ');
    for (const match of text.matchAll(/[a-z][a-z0-9-]+\/[a-z][a-z0-9-]+/g)) used.add(match[0]);
  }
  const codeLike = [...used].filter((token) => !PROSE_SLASH_TOKENS.has(token) && !codeSet.has(token));
  assert.deepEqual(codeLike.sort(), [], 'code-like tokens in help prose that still have no help.errorCodes lookup row');
  assert.equal(codeSet.size, 72);
});

// ---------------------------------------------------------------------------
// 8. F-005 — API-only inventory labels; F-007 revoke-all; F-008 labels
// ---------------------------------------------------------------------------

const API_ONLY_ACTIONS = Object.freeze([
  'knowledge.create', 'knowledge.verify', 'plugin.update', 'workspace.create',
  'workspace.delete', 'goal.verify', 'automation.create',
]);

test('F-005 re-audit: seven API-only inventory actions carry apiOnly + a note and no button-like label', () => {
  const rows = API_ONLY_ACTIONS.map((id) => {
    const row = HELP.inventory.actions.find((entry) => entry.id === id);
    assert.ok(row, `inventory action ${id} exists`);
    return row;
  });
  for (const row of rows) {
    assert.equal(row.apiOnly, true, `${row.id} must be apiOnly`);
    assert.match(row.labels.en, /\(API\)$/, `${row.id} en label must be API-scoped`);
    assert.match(row.labels.ar, /\(API\)$/, `${row.id} ar label must be API-scoped`);
    assert.match(row.note, /API only/i, `${row.id} note must say API only`);
    assert.ok(/\/api\/v1\//.test(row.note), `${row.id} note must point at an API route`);
  }
  assert.equal(
    rows.find((row) => row.id === 'automation.create').labels.en,
    'Schedule prompt for later (API)',
    'automation.create must no longer be the non-existent New automation button',
  );
  assert.match(rows.find((row) => row.id === 'automation.create').note, /POST \/api\/v1\/prompts/);
  assert.match(rows.find((row) => row.id === 'automation.create').note, /scheduledFor/);
  assert.match(rows.find((row) => row.id === 'automation.create').note, /no New automation button/);

  // The callout labels the help calls absent must still not be button text in the client.
  for (const label of ['Add knowledge', 'Update plugin', 'New automation', 'Verify criterion', 'Delete workspace']) {
    assert.equal(CLIENT_SOURCE.includes(`>${label.toLowerCase()}<`), false, `v3 client now has a ${label} control; re-audit F-005`);
  }
  // The changed labels are no longer button-like labels in help inventory.
  for (const oldLabel of ['New automation', 'Create knowledge record', 'Verify knowledge record']) {
    assert.equal(rows.some((row) => row.labels.en === oldLabel), false, `old button label ${oldLabel} remains`);
  }
});

test('F-007 re-audit: full-admin revoke-all is API-only in en+ar and the route exists (owner-only)', () => {
  const en = sectionText('full-admin-access', 'en', 'revoke');
  const ar = sectionText('full-admin-access', 'ar', 'revoke');
  for (const [label, text] of [['en revoke', en], ['ar revoke', ar]]) {
    assert.ok(text.includes('POST /api/v1/permissions/revoke-all'), `${label} missing revoke-all route`);
    assert.ok(/API[- ]only|API فقط/i.test(text), `${label} must mark the all-grants path API-only`);
    assert.ok(/owner[- ]only|للمالك فقط/i.test(text), `${label} must mark it owner-only`);
  }
  assert.ok(en.includes('no revoke-all button'), 'en revoke must say there is no revoke-all button');
  assert.ok(ar.includes('مفيش زر revoke-all'), 'ar revoke must say there is no revoke-all button');
  assert.ok(APP_SRC.includes("app.post('/api/v1/permissions/revoke-all'"), 'revoke-all route must exist in runtime');
  // The UI paths remain the Settings Permissions card and the composer.
  assert.ok(en.includes('Revoke access'));
});

test('F-008 re-audit: corrected UI label drift is gone and the shipped labels exist in the client', () => {
  const oldDrift = [
    'V7 Data and Memory',
    'Mission title',
    'Baseline/current/target',
    'Cancellation requested — check the row again',
    'Settings, trusted devices',
  ];
  for (const claim of oldDrift) assert.equal(HELP_TEXT.includes(claim), false, `old label drift remains: ${claim}`);
  assert.equal(/Skip next(?!…)/.test(HELP_TEXT), false, 'old Skip next label without ellipsis remains');
  assert.ok(HELP_TEXT.includes('V7 Data & Memory'), 'corrected V7 Data & Memory label missing');
  assert.ok(HELP_TEXT.includes('Skip next…'), 'corrected Skip next… label missing');
  assert.ok(HELP_TEXT.includes('Cancellation requested.'), 'corrected Cancellation requested. label missing');
  assert.ok(HELP_TEXT.includes('Remote Control → Trusted devices'), 'corrected Trusted devices path missing');
  assert.ok(HELP_TEXT.includes('Revoke device…'), 'corrected Revoke device… label missing');
  assert.ok(HELP_TEXT.includes('Baseline / Current state / Target state'), 'corrected mission baseline label missing');

  const corrected = ['V7 Data & Memory', 'Baseline', 'Current state', 'Target state', 'Skip next…', 'Cancellation requested.', 'Trusted devices', 'Revoke device…', 'Apply to live profile…'];
  for (const label of corrected) {
    assert.ok(CLIENT_SOURCE.includes(label.toLowerCase()), `shipped client no longer contains corrected label: ${label}`);
  }
});

// ---------------------------------------------------------------------------
// 9. Availability spot checks that the re-audit still relies on
// ---------------------------------------------------------------------------

test('availability spot checks: Steer is shipped for queued/waiting prompts and absent capabilities are still not claimed', () => {
  assert.equal(/\bsteer\b/i.test(APP_SRC), true, 'runtime source contains the owner-only Steer route');
  assert.equal(HELP.flags.find((flag) => flag.id === 'steer').status, 'available');
  assert.equal(HELP.inventory.actions.find((action) => action.id === 'queue.steer').availability, 'available');
  assert.match(HELP.inventory.actions.find((action) => action.id === 'queue.steer').note, /queued\/waiting/);
  const steer = articleById('steer-and-delivery-lifecycle');
  assert.ok(articleText(steer, 'en').includes('Steer is now shipped as a real owner-only action'));
  assert.ok(articleText(steer, 'en').includes('cannot be steered'));
  assert.ok(articleText(steer, 'ar').includes('Steer بقى متشحن'));

  for (const term of ['Agent Studio', 'V9', 'Widget', 'WhatsApp', 'Add Device', 'device enrollment', 'Night Shift', 'Auto Team']) {
    assert.equal(HELP_TEXT.includes(term), false, `help mentions ${term}; verify it is labelled unavailable/experimental and covered`);
  }

  // Every API path written in help must exist in runtime/client source (19 after adding the owner-only Steer route).
  const paths = new Set();
  for (const article of HELP.articles) {
    for (const locale of ['en', 'ar']) {
      for (const section of article.locales[locale].body) {
        for (const match of section.text.matchAll(/\/api\/v1\/[A-Za-z0-9_\/:.-]+/g)) {
          paths.add(match[0].replace(/[.,;:)]+$/, ''));
        }
      }
    }
  }
  assert.equal(paths.size, 24, 'help API path inventory after v1.4.6 + w744 (/api/v1/schedules/:id/approval-request was added by the approved manual run copy); re-audit');
  const missing = [...paths].filter((route) => !RUNTIME_SOURCE.includes(route));
  assert.deepEqual(missing, [], `help API paths missing from runtime source: ${missing.join(', ')}`);
  assert.ok(paths.has('/api/v1/prompts/:id/steer'));
  assert.ok(paths.has('/api/v1/help/search'));
  assert.ok(paths.has('/api/v1/permissions/revoke-all'));
  assert.ok(paths.has('/api/v1/knowledge/:id/verify'));
  assert.ok(paths.has('/api/v1/v7/power-recovery/readiness'), 'help documents the read-only owner PWR readiness route');
  // The schedules service has no webhook field (the article's webhook statement stays true).
  assert.equal(read('packages/shall-product/src/schedules.js').includes('webhook'), false);
});

// ---------------------------------------------------------------------------
// 10. Benchmark — 262 queries through the actual helpCenter searchHelp
// ---------------------------------------------------------------------------

test('benchmark after remediation: 262/262 top-1 and top-3, 30/30 critical first through helpCenter.searchHelp; unreviewed', () => {
  const index = buildHelpIndex(HELP);
  let top1 = 0;
  let top3 = 0;
  let criticalTotal = 0;
  let criticalTop1 = 0;
  for (const query of HELP.benchmark.queries) {
    const result = searchHelp(index, query.query, { locale: query.locale, limit: 5 });
    const ranked = result.results.map((row) => row.articleId);
    const expected = query.expected ?? [];
    assert.ok(expected.length > 0, `query ${query.id} has expected ids`);
    if (ranked.length && expected.includes(ranked[0])) top1 += 1;
    if (expected.some((id) => ranked.slice(0, 3).includes(id))) top3 += 1;
    if (query.critical === true) {
      criticalTotal += 1;
      if (ranked.length && expected.includes(ranked[0])) criticalTop1 += 1;
    }
  }
  assert.equal(HELP.benchmark.queries.length, 262);
  assert.equal(top1, 262);
  assert.equal(top3, 262);
  assert.equal(criticalTotal, 30);
  assert.equal(criticalTop1, 30);

  // Same numbers through the benchmark helper; it must stay provisional.
  const benchmark = benchmarkHelp(index, HELP.benchmark.queries, { limit: 5, iterations: 1, measureLatency: false });
  assert.equal(benchmark.total, 262);
  assert.equal(benchmark.top1Hit, 262);
  assert.equal(benchmark.top3Hit, 262);
  assert.equal(benchmark.critical.total, 30);
  assert.equal(benchmark.critical.top1Hit, 30);
  assert.equal(benchmark.critical.allTop1Hit, true);
  assert.equal(benchmark.misses.length, 0);
  assert.equal(benchmark.reviewed, false);
  assert.equal(benchmark.reviewer, null);
});

// ---------------------------------------------------------------------------
// 11. Still-open w309 findings (recorded, non-blocking at their own severity)
// ---------------------------------------------------------------------------

test('F-006 / F-010 remain open at their original severities; F-009 is fixed in v1.4.3', (t) => {
  // F-006 (medium): the 27-row screen inventory is still partial relative to VIEW_META.
  const keys = viewMetaKeys(read('apps/local-runtime/src/v3-client.js'));
  assert.equal(keys.length, 49);
  const inventoryIds = new Set(HELP.inventory.screens.map((row) => row.id));
  const alias = (key) => (key === 'code-files' ? 'files' : key.startsWith('game-') ? 'game' : key);
  const unmapped = keys.filter((key) => !inventoryIds.has(alias(key)));
  assert.equal(unmapped.length, 24, 'F-006 unmapped view count changed; update the finding (w750 approvals view adds 49 keys / 24 unmapped)');
  assert.ok(unmapped.includes('intelligence') && unmapped.includes('traceability'));
  assert.equal(HELP.inventory.screens.find((row) => row.id === 'backup-recovery').labels.en, 'Backup & recovery');
  t.diagnostic(`OPEN F-006 medium: ${unmapped.length} VIEW_META views still have no inventory row`);

  // F-009 (low) is FIXED in v1.4.3: the article now documents the V7 pairing
  // challenges (TTL, manual lockout, rate limits, Settings UI) and no longer
  // says there is no rate limiter.
  const pairing = sectionText('remote-device-loss', 'en', 'pairing');
  const challenges = sectionText('remote-device-loss', 'en', 'pairing-challenges');
  const limits = sectionText('remote-device-loss', 'en', 'limits');
  assert.ok(pairing.includes('8-character'));
  assert.ok(pairing.includes('15 minutes'));
  assert.equal(/no .*rate limiter yet/i.test(limits), false, 'F-009 fixed: stale no-rate-limiter claim is gone');
  assert.ok(challenges.includes('5 minutes'));
  assert.ok(challenges.includes('Five failed manual-code attempts'));
  assert.ok(challenges.includes('20 per 10 minutes'));
  assert.ok(challenges.includes('60 per minute per device'));
  assert.ok(challenges.includes('10 per minute per device'));
  assert.ok(HELP_TEXT.includes('/api/v1/remote-control/pairings'));
  t.diagnostic('FIXED F-009 low: V7 pairing challenges + TTL/lockout/rate limits documented; stale claim removed');

  // F-010 (warning): the named capability families are still absent from help.
  for (const term of ['Agent Studio', 'V9', 'Widget', 'WhatsApp', 'Add Device', 'device enrollment', 'Night Shift', 'Auto Team']) {
    assert.equal(HELP_TEXT.includes(term), false, `F-010 coverage gap changed for ${term}`);
  }
  t.diagnostic('OPEN F-010 warning: capability-family help coverage gaps remain (absent, never falsely claimed)');
});

test('re-audit low observations: w232 token fixed in v1.4.3, ambiguous in-place flag label remains', (t) => {
  // R-001 (low) is FIXED in v1.4.3: the reader-facing article no longer cites
  // the internal workstream token w232 in either locale.
  const scheduleEn = sectionText('automations-and-schedules', 'en', 'schedules');
  const scheduleAr = sectionText('automations-and-schedules', 'ar', 'schedules');
  assert.equal(HELP_TEXT.includes('w232'), false, 'the internal w232 token must be gone from both locales');
  assert.equal(scheduleEn.includes('w232') || scheduleAr.includes('w232'), false);
  assert.ok(scheduleEn.includes('A schedule executor exists but is opt-in and off by default'));
  t.diagnostic('FIXED R-001: internal w232 token removed from the schedules section');

  // New observation R-002 (low, wording ambiguity): the disabled flag label
  // "In-place restore and rollback" sits beside the new live-profile apply text.
  const flag = HELP.flags.find((row) => row.id === 'backup-restore-in-place');
  assert.equal(flag.status, 'disabled');
  assert.equal(flag.label.en, 'In-place restore and rollback');
  t.diagnostic('NEW LOW R-002: disabled "In-place restore and rollback" flag label is narrower than the new live-profile apply wording');
});

// ---------------------------------------------------------------------------
// 12. Evidence report binding + blocking-finding gate
// ---------------------------------------------------------------------------

test('re-audit evidence report binds the audited help hash, counts, benchmark and coverage results', () => {
  assert.ok(existsSync(path.join(ROOT, EVIDENCE_PATH)), `missing ${EVIDENCE_PATH}`);
  const report = JSON.parse(read(EVIDENCE_PATH));
  assert.equal(report.schema, 'shall.v10.helpReaudit.v1');
  assert.equal(report.worker, 'w321-help-reaudit');
  assert.equal(report.branch, 'swarm/v10-h03-help-reaudit');
  assert.equal(report.auditedSource.path, HELP_PATH);
  // The w321 re-audit evidence is a historical v1.3.0 snapshot (sha256 18287b96...).
  // SW-516 added three articles (v1.4.0) after that audit; the live-corpus assertions
  // above cover the current source. The snapshot is not rewritten or self-reviewed.
  assert.equal(report.auditedSource.sha256, '18287b969f140cf4aa426fcf9d1a90c29ecb5bc9306dc89612c4a7f48d2a3753');
  assert.notEqual(report.auditedSource.sha256, HELP_SHA256, 'the w321 evidence stays the historical v1.3.0 snapshot');
  assert.equal(report.auditedSource.version, '1.3.0');
  assert.equal(report.auditedSource.articleCount, 23);
  assert.equal(report.auditedSource.criticalSafetyArticles, 18);
  assert.equal(report.auditedSource.localizedSections.en, 109);
  assert.equal(report.auditedSource.localizedSections.ar, 109);
  assert.equal(report.auditedSource.localizedSections.total, 218);
  assert.equal(report.auditedSource.errorCodes, 60);
  assert.equal(report.auditedSource.flags, 20);
  assert.equal(report.auditedSource.inventoryScreens, 27);
  assert.equal(report.auditedSource.inventoryActions, 80);
  assert.equal(report.auditedSource.benchmarkQueries, 262);
  assert.equal(report.benchmark.top1Hit, 262);
  assert.equal(report.benchmark.top3Hit, 262);
  assert.equal(report.benchmark.criticalTotal, 30);
  assert.equal(report.benchmark.criticalTop1Hit, 30);
  assert.equal(report.benchmark.reviewed, false);
  assert.equal(report.coverage.ok, false);
  assert.equal(report.coverage.failures, 18);
  assert.equal(report.coverage.screensMapped, 27);
  assert.equal(report.coverage.actionsMapped, 80);
  assert.equal(report.qualityAudit.findings, 37);
  assert.equal(report.qualityAudit.criticalGateFailures, 36);
  assert.equal(report.scan.localizedSectionsScanned, 218);
  assert.equal(report.scan.secrets, 0);
  assert.equal(report.scan.placeholders, 0);
  assert.equal(report.scan.untranslated, 0);
  assert.equal(report.scan.realData, 0);
  assert.equal(report.scan.availabilityFalseClaims, 0);
  assert.equal(report.uiCopyPending.status, 'pending');
  assert.equal(report.uiCopyPending.countedAsDocsAccuracyDefect, false);
  assert.ok(Array.isArray(report.findings) && report.findings.length >= 10);
  const resolved = report.findings.filter((finding) => finding.status === 'resolved').map((finding) => finding.id);
  for (const id of ['F-001', 'F-002', 'F-003', 'F-004', 'F-005', 'F-007', 'F-008']) {
    assert.ok(resolved.includes(id), `evidence must record ${id} as resolved`);
  }
  const open = report.findings.filter((finding) => finding.status === 'open');
  for (const id of ['F-006', 'F-009', 'F-010']) assert.ok(open.some((finding) => finding.id === id), `evidence must record ${id} still open`);
});

test('re-audit gate: no open critical or high documentation-accuracy defect remains in the evidence report', () => {
  const report = JSON.parse(read(EVIDENCE_PATH));
  const blocking = report.findings.filter(
    (finding) => finding.status === 'open' && (finding.severity === 'critical' || finding.severity === 'high'),
  );
  assert.deepEqual(blocking.map((finding) => finding.id), [], 'critical/high documentation-accuracy defects remain');
  assert.equal(report.reaudit.critical, 0);
  assert.equal(report.reaudit.high, 0);
  assert.match(report.reaudit.verdict, /^PASS\b/);
});
