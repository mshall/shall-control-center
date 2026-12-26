// HELP-PWR-V146-INDEPENDENT-VALIDATION — independent static/wired validation
// of the Help v1.4.6 Device Power & Recovery (PWR) claims after the w635 fixes
// for the three Low documentation-accuracy findings raised by the w634 audit.
// The original w634 audit of v1.4.5 remains historical evidence
// (reports/evidence/v10-help-pwr-v145-independent-audit-2026-12-23.json).
//
// Read-only audit: this file only reads tracked source/evidence and imports
// pure modules. It starts no server or browser, opens no socket, runs no OS,
// device, battery, relay, network or power probe, touches no credential or
// Keychain/SecureStore path, and performs no account/device action.
//
// What is independently checked (not copied from w633's own suite):
//   * v1.4.6 source identity, counts and the RED reviewed:false gate;
//   * EN + AR power-recovery claims vs the actual route/handler/UI code;
//   * stale "not wired / مش موصول" absence with a detector negative control;
//   * contextual registry, embedded HELP_CONTEXTUAL equality + tamper control;
//   * 39 PWR helpIds / 36 hooked / 3 unmapped and the 60/37/36 hook table;
//   * H08 counts re-derived from the 1039 raw inventory rows + hash pins;
//   * handler 401/403/405 + Allow: GET, zero-argument reader, request-spoof
//     resistance, absent-input all-untested default, no probe/action/polling.
//
// It re-verifies the three W634 Low documentation-accuracy findings are FIXED
// in Help v1.4.6 (w635), keeping the original code-behaviour invariants and
// negative controls intact:
//   F1 the pure evaluator sub-reports are still frozen server-side, but the
//      route jsonClone response and the browser JSON.parse data are NOT; the
//      v1.4.6 wording no longer claims a deep-frozen route/panel transport;
//   F2 the rendered nav label / view heading is "Remote Control" (the panel is
//      rendered in renderRemote()); the v1.4.6 Help wayfinding is
//      "Remote Control -> Device Power & Recovery", never "My Devices -> ...";
//   F3 re-entering the remote view or changing project/workspace re-runs
//      loadCurrentView, so the v1.4.6 wording says GET on open, explicit
//      Refresh and current-view reload, with no timer or polling.
// The tests below assert the ACTUAL code behaviour for those three; they do
// not weaken any product/help assertion.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  CONTEXTUAL_HELP_CONTENT,
  CONTEXTUAL_HELP_ENTRIES,
  answerContextualHelp,
  listContextualHelpEntries,
} from '../../../packages/shall-product/src/contextualHelp.js';
import { helpSourceHash } from '../../../packages/shall-product/src/helpBundle.js';
import { checkHelpCoverage } from '../../../packages/shall-product/src/helpCenter.js';
import { auditHelpQuality } from '../../../packages/shall-product/src/helpQuality.js';
import {
  POWER_RECOVERY_CAPABILITIES,
  POWER_RECOVERY_CHECK_DEFINITIONS,
  POWER_RECOVERY_MODELS,
  POWER_RECOVERY_STATES,
  evaluatePowerReadiness,
} from '../../../packages/shall-product/src/powerRecovery.js';
import {
  POWER_RECOVERY_ROUTE_ERROR_CODES,
  POWER_RECOVERY_ROUTE_METHOD,
  POWER_RECOVERY_ROUTE_PATH,
  POWER_RECOVERY_ROUTE_SCHEMA,
  POWER_RECOVERY_ROUTE_VERSION,
  buildPowerRecoveryReport,
  createPowerRecoveryRouteHandler,
} from '../src/v7PowerRecoveryWiring.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const readText = (relative) => readFileSync(join(REPO_ROOT, relative), 'utf8');

const HELP_PATH = 'docs/help/shall-help.v1.json';
const CLIENT_PATH = 'apps/local-runtime/src/v3-client.js';
const APP_PATH = 'apps/local-runtime/src/app.js';
const WIRING_PATH = 'apps/local-runtime/src/v7PowerRecoveryWiring.js';
const MODEL_PATH = 'packages/shall-product/src/powerRecovery.js';
const CONTEXTUAL_PATH = 'packages/shall-product/src/contextualHelp.js';
const INVENTORY_PATH = 'reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json';
const VALIDATION_PATH = 'reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json';
const V146_EVIDENCE_PATH = 'reports/evidence/v7-help-pwr-v146-2026-12-23.json';
const V145_EVIDENCE_PATH = 'reports/evidence/v7-help-pwr-v145-2026-12-23.json';
const V144_EVIDENCE_PATH = 'reports/evidence/v7-help-pwr-v144-2026-12-23.json';

// Independent pins (proved from the files below, never from a doc claim).
// Historical v1.4.6 evidence identity (sealed PWR snapshot — kept for evidence asserts).
const SOURCE_BYTES = 607089;
const SOURCE_SHA = 'cda7202db5071dd6d7a1d85980727404ea02d0018ccf98d7cf122b6096a144d2';
const SOURCE_SEMANTIC = 'dd7342f607b9070cba8fb2b2e9fd8b2b3943d5df982e830592a76cff62762afa';
// w667 UX help-search content correction: the LIVE source moved; counts/review unchanged.
const CURRENT_SOURCE_BYTES = 624421;
const CURRENT_SOURCE_SHA = '0258c2a914bdf58a02e901e68b3069e568ca211ffe961d13bb095198418cff7f';
const CURRENT_SOURCE_SEMANTIC = 'd6a558770c9cfb938c91cb6249436e29933f7ad33469ec823da8b3a21297f204';
const V3_SHA = '9d95591fe8abcbf596a059f33bfd924b18361e7d9ff515356ff545e1884e7c96';
const V3_BYTES = 3345176;
const V3_LINES = 40788;
const V146_V3_SHA = '6c3bc6b6732c7b780fd0ec83a10387a33f8029efbf98bb74f1a001255bf61c9e';
const APP_SHA = '7954a9b19ecf38b02f8c10433bc6c3ad7d496de6cd469cd1329497e31db6b7e2';
const H08_INVENTORY_SHA = '5b275cfa7b6b2caac83e712d1a330fe536998e922514fbd3936b64073de8a48c';
const H08_TOTAL = 1039;
const H08_HOOKED = 997;
const H08_MISSING = 42;
const H08_PERCENT = 95.96;
const H08_TRIGGERS = 164;

const NOW = Date.parse('2026-12-23T23:15:00.000Z');
const ISO = new Date(NOW).toISOString();

const HELP_RAW = readText(HELP_PATH);
const HELP = JSON.parse(HELP_RAW);
const CLIENT = readText(CLIENT_PATH);
const APP = readText(APP_PATH);
// APPJS-EXTRACTION-5: the central auth gate lives in requestAuthGate.js.
const AUTH_GATE = readText('apps/local-runtime/src/requestAuthGate.js');
const WIRING = readText(WIRING_PATH);
const MODEL = readText(MODEL_PATH);
const CONTEXTUAL_SRC = readText(CONTEXTUAL_PATH);
const INVENTORY = JSON.parse(readText(INVENTORY_PATH));
const VALIDATION = JSON.parse(readText(VALIDATION_PATH));
const V146_EVIDENCE = JSON.parse(readText(V146_EVIDENCE_PATH));
const V145_EVIDENCE = JSON.parse(readText(V145_EVIDENCE_PATH));
const V144_EVIDENCE = JSON.parse(readText(V144_EVIDENCE_PATH));
const ITEMS = INVENTORY.inventory.items;

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const lineCount = (text) => text.split('\n').length - 1;
const normalize = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const stripBidi = (value) => String(value).replace(/[\u2066\u2067\u2068\u2069]/g, '');
const uniqueSorted = (values) => [...new Set(values)].sort();

const ARTICLE = HELP.articles.find((entry) => entry.id === 'power-recovery');
assert.ok(ARTICLE, 'power-recovery article exists');

const PWR_CONTENT_IDS = Object.keys(CONTEXTUAL_HELP_CONTENT).filter((id) => id.startsWith('power-'));
const PURE_ENTRIES = listContextualHelpEntries();
const PWR_ENTRIES = PURE_ENTRIES.filter((entry) => entry.contentId.startsWith('power-'));
const PWR_IDS = uniqueSorted(PWR_ENTRIES.map((entry) => entry.helpId));
const UNMAPPED = ['power-recovery.account-isolation', 'power-recovery.thresholds', 'power-recovery.transfer'];

function parseEmbeddedContextual() {
  const start = CLIENT.indexOf('const HELP_CONTEXTUAL = {');
  assert.ok(start > 0, 'HELP_CONTEXTUAL is present in v3-client.js');
  const brace = CLIENT.indexOf('{', start);
  const end = CLIENT.indexOf('\n};', brace);
  assert.ok(end > brace, 'HELP_CONTEXTUAL terminates');
  return JSON.parse(CLIENT.slice(brace, end + 2));
}

function parseClientArray(name) {
  const start = CLIENT.indexOf(`const ${name} = [`);
  assert.ok(start > 0, `${name} is present in v3-client.js`);
  const open = CLIENT.indexOf('[', start);
  const end = CLIENT.indexOf('\n];\n', start);
  assert.ok(end > start, `${name} terminates`);
  return vm.runInNewContext(`(${CLIENT.slice(open, end + 2)})`, {});
}

const EMBED = parseEmbeddedContextual();
const HOOK_SPECS = parseClientArray('HELP_HOOK_SPECS_EXPANDED');
const PWR_SPECS = HOOK_SPECS.filter((spec) => spec.helpId === 'surface.power-recovery' || String(spec.helpId).startsWith('power-recovery.'));
const PWR_HOOK_IDS = uniqueSorted(PWR_SPECS.map((spec) => spec.helpId));
const UNMAPPED_ACTUAL = PWR_IDS.filter((id) => !PWR_HOOK_IDS.includes(id));

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------
function articleText(locale) {
  const block = ARTICLE.locales[locale];
  return stripBidi([block.title, ...block.headings, ...block.body.map((section) => section.text)].join('\n'));
}

function contentText(contentId, locale) {
  const block = CONTEXTUAL_HELP_CONTENT[contentId].locales[locale];
  return stripBidi([
    block.title, block.plainAnswer, ...Object.values(block.sections),
    ...block.examples.flatMap((example) => [example.title, example.body]),
  ].join('\n'));
}

function embeddedText(helpId, locale) {
  const entry = EMBED[helpId];
  assert.ok(entry, `${helpId} is embedded`);
  return stripBidi(`${entry[locale].title}\n${entry[locale].answer}`);
}

const STALE_EN = /not wired|unwired|model-only|nothing is wired|no route|no panel|no UI panel|planned My Devices|metadata-only contextual/gi;
const STALE_AR = ['مش موصول', 'غير موصول', 'المخططة', 'موديل بس ومش موصول', 'مفيش لوحة', 'نموذج اصطناعي نقي بس: مفيش لوحة'];

function staleHits(text, locale) {
  if (locale === 'en') return [...new Set((text.match(STALE_EN) ?? []).map((hit) => hit.toLowerCase()))];
  const normalized = stripBidi(text);
  return STALE_AR.filter((needle) => normalized.includes(needle));
}

function embedMismatches(embed) {
  const issues = [];
  const pureIds = new Set(PURE_ENTRIES.map((entry) => entry.helpId));
  for (const id of pureIds) {
    if (!embed[id]) { issues.push(`${id}:missing`); continue; }
    for (const locale of ['en', 'ar']) {
      const pure = answerContextualHelp({ helpId: id, locale });
      if (embed[id][locale]?.title !== pure.title) issues.push(`${id}/${locale}/title`);
      if (embed[id][locale]?.answer !== pure.plainAnswer) issues.push(`${id}/${locale}/answer`);
    }
  }
  for (const id of Object.keys(embed)) if (!pureIds.has(id)) issues.push(`${id}:extra`);
  return issues;
}

const QUESTION_MARK_TRIGGER_RE = /^(?:\?|？)$|^(?:help|help me|مساعدة|المساعدة)(?:\s*[:—-].*)?$/i;
const H08_LABEL_TRIGGERS = ITEMS.filter((item) =>
  QUESTION_MARK_TRIGGER_RE.test(normalize(item.label))
  || QUESTION_MARK_TRIGGER_RE.test(normalize(item.ariaLabel))
  || QUESTION_MARK_TRIGGER_RE.test(normalize(item.title)));
const H08_ACTION_TRIGGERS = ITEMS.filter((item) => String(item.action || '').startsWith('data-help-trigger='));

function recomputeH08(items) {
  const total = items.length;
  const hooked = items.filter((item) => item.helpHookKind).length;
  return {
    total,
    hooked,
    missing: total - hooked,
    percent: Number(((hooked / total) * 100).toFixed(2)),
    questionMarks: items.filter((item) =>
      QUESTION_MARK_TRIGGER_RE.test(normalize(item.label))
      || QUESTION_MARK_TRIGGER_RE.test(normalize(item.ariaLabel))
      || QUESTION_MARK_TRIGGER_RE.test(normalize(item.title))).length,
  };
}

// ---------------------------------------------------------------------------
// 1. Source identity, counts, and the unchanged RED review gate
// ---------------------------------------------------------------------------
test('AUDIT-01 source identity is Help v1.4.6: bytes / raw sha / semantic hash and counts independently recomputed', () => {
  assert.equal(HELP.schema, 'shall.help.source.v1');
  assert.equal(HELP.version, '1.4.6');
  assert.equal(HELP.updatedAt, '2026-12-23');
  assert.equal(Buffer.byteLength(HELP_RAW), CURRENT_SOURCE_BYTES);
  assert.equal(sha256(HELP_RAW), CURRENT_SOURCE_SHA);
  assert.equal(helpSourceHash(HELP), CURRENT_SOURCE_SEMANTIC);
  assert.equal(HELP.reviewed, false);
  assert.equal(HELP.sourceStatus, 'baseline-authored-unreviewed');

  assert.equal(HELP.articles.length, 30);
  assert.equal(HELP.articles.filter((entry) => entry.criticalSafety === true).length, 18);
  assert.equal(HELP.articles.reduce((n, entry) => n + entry.locales.en.body.length, 0), 160);
  assert.equal(HELP.articles.reduce((n, entry) => n + entry.locales.ar.body.length, 0), 160);
  assert.equal(HELP.articles.reduce((n, entry) => n + (entry.examples?.length ?? 0), 0), 60);
  assert.equal(HELP.interactiveEntries.length, 101);
  assert.equal(HELP.errorCodes.length, 72);
  assert.equal(HELP.flags.length, 20);
  assert.equal(HELP.benchmark.queries.length, 262);

  // The current client identity after the W652 faultLab wiring + UI
  // pin refresh; the
  // v1.4.6 Help evidence snapshot below keeps its own frozen v3-client identity.
  assert.equal(Buffer.byteLength(CLIENT), V3_BYTES);
  assert.equal(lineCount(CLIENT), V3_LINES);
  assert.equal(sha256(CLIENT), V3_SHA);
  assert.equal(sha256(APP), APP_SHA);
  assert.equal(lineCount(APP), 14962);
  assert.equal(APP.includes('powerRecoveryInput = null,'), true);
  assert.equal((APP.match(/registerV7PowerRecoveryRoute\(app/g) ?? []).length, 1);
});

test('AUDIT-02 Help gate is still RED: reviewed:false, every verifiedAt null, 18 critical pending, 0/18 independent, 37 quality findings', () => {
  assert.equal(HELP.reviewed, false);
  assert.equal(HELP.reviewQueue.status, 'pending-independent-review');
  assert.equal(HELP.reviewQueue.reviewed, false);
  assert.equal(HELP.reviewQueue.pendingArticles.length, 30);
  assert.equal(HELP.reviewQueue.pendingCriticalArticles.length, 18);
  assert.ok(HELP.reviewQueue.pendingArticles.includes('power-recovery'));
  assert.equal(HELP.reviewQueue.pendingCriticalArticles.includes('power-recovery'), false, 'power-recovery is not one of the 18 critical articles');
  assert.equal(HELP.reviewQueue.pendingCounts.articles, 30);
  assert.equal(HELP.reviewQueue.pendingCounts.criticalArticles, 18);
  for (const entry of HELP.articles) {
    assert.equal(entry.verifiedAt, null, `${entry.id} verifiedAt stays null`);
    assert.equal(entry.verifiedBaseline, null, `${entry.id} verifiedBaseline stays null`);
  }
  assert.equal(HELP.articles.filter((entry) => entry.verifiedAt !== null).length, 0);

  const coverage = checkHelpCoverage(HELP, { now: ISO });
  assert.equal(coverage.ok, false);
  assert.equal(coverage.summary.failures, 18);
  assert.deepEqual(coverage.summary.byCode, { 'missing-critical-verification': 18 });
  assert.equal(coverage.summary.articles.critical, 18);
  assert.equal(coverage.summary.articles.fullyLocalized, 30);

  const quality = auditHelpQuality(HELP, { now: ISO });
  assert.equal(quality.ok, false);
  assert.equal(quality.findings.length, 37);
  assert.deepEqual(quality.summary.byCode, {
    'missing-critical-verification': 18,
    'critical-review-missing': 18,
    'benchmark-unreviewed': 1,
  });
  assert.equal(quality.summary.articles.criticalWithIndependentReview, 0);
  assert.equal(quality.benchmark.reviewed, false);
  assert.equal(quality.summary.interactiveEntries.source, 101);

  // The power-recovery article itself is still unreviewed (not criticalSafety).
  assert.equal(ARTICLE.criticalSafety, false);
  assert.equal(ARTICLE.verifiedAt, null);
  assert.equal(ARTICLE.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(ARTICLE.version, '1.0.0');
  assert.deepEqual(ARTICLE.helpCapability, { readOnly: true, noAction: true });
  assert.deepEqual(ARTICLE.actions, []);
  assert.deepEqual(ARTICLE.screens, ['remote']);
});

// ---------------------------------------------------------------------------
// 2. EN + AR claims against the actual route / UI / counts
// ---------------------------------------------------------------------------
test('AUDIT-03 EN power-recovery article states the wired read-only truth, the 39/36/3 wiring and the H08 RED counts', () => {
  assert.equal(ARTICLE.slug, 'power-recovery');
  assert.equal(ARTICLE.anchors.length, 10);
  assert.deepEqual(ARTICLE.anchors, ['what', 'readiness', 'states', 'relay', 'capabilities', 'thresholds', 'transfer', 'account-isolation', 'intel-matrix', 'limits']);
  assert.equal(ARTICLE.locales.en.body.length, 10);
  assert.equal(ARTICLE.locales.ar.body.length, 10);
  assert.deepEqual(ARTICLE.locales.en.headings, ARTICLE.locales.en.body.map((section) => section.heading));

  const en = articleText('en');
  for (const term of [
    // route / panel / auth / injection / GET-only truth
    '/api/v1/v7/power-recovery/readiness', 'owner-only', 'GET', 'Remote Control', 'Remote Control → Device Power & Recovery', 'Device Power & Recovery',
    'read-only', 'explicit Refresh', 'when opened', 'when the current view reloads', 'same-view re-entry', 'server-injected', '12 checks', '9 capability rows',
    'unreachable', 'all 12 checks untested', 'no polling timer', 'no probe',
    'no scheduler', 'no power command', 'no real device', 'no wake',
    'no real device, battery, relay or Intel execution',
    // wiring counts
    '101 pure', '36 of the 39 PWR', 'unmapped', 'thresholds, transfer, account-isolation',
    // H08 RED counts (also cross-checked numerically in AUDIT-09)
    '1039 controls / 997 hooked / 42 missing', '95.96%', '164 ? triggers',
    // review gate
    'reviewed:false', '18 critical', '0 independent reviews',
    // honest hardware limits
    'Intel row remains untested', 'synthetic', 'hardware evidence',
  ]) assert.ok(en.includes(term), `EN article states: ${term}`);

  // The numeric H08 sentence in the article must equal the recomputed counts.
  const h08 = recomputeH08(ITEMS);
  assert.ok(en.includes(`${h08.total} controls / ${h08.hooked} hooked / ${h08.missing} missing`));
  assert.ok(en.includes(`(${h08.percent}%) with ${h08.questionMarks} ? triggers`));
});

test('AUDIT-04 AR power-recovery article carries the same wired read-only truth and honest limits', () => {
  const ar = articleText('ar');
  for (const term of [
    '/api/v1/v7/power-recovery/readiness', 'موصول', 'للقراءة فقط', 'Refresh', 'السيرفر',
    '12 فحص', '9 صفوف قدرات', 'unreachable', 'untested',
    '1039 كنترول / 997 موصول / 42 ناقص', '95.96%', '164', 'reviewed:false', '18 مقال',
    'مفيش فحص حي', 'مفيش إيقاظ', 'scheduler', 'أمر', 'السيرفر',
    'MacBookPro16,1', 'x86_64', '70 صف', 'اصطناعي',
  ]) assert.ok(ar.includes(term), `AR article states: ${term}`);
  assert.equal(ar.includes('/api/v1/v7/power-recovery/readiness'), true);
  assert.equal(articleText('en').includes('/api/v1/v7/power-recovery/readiness'), true);
});

test('AUDIT-05 stale "not wired / مش موصول" wording is absent from article + PWR contextual sets + embed; detector negative control fires', () => {
  for (const locale of ['en', 'ar']) {
    assert.deepEqual(staleHits(articleText(locale), locale), [], `article/${locale} has no stale wiring wording`);
  }
  for (const contentId of PWR_CONTENT_IDS) {
    for (const locale of ['en', 'ar']) {
      assert.deepEqual(staleHits(contentText(contentId, locale), locale), [], `${contentId}/${locale} has no stale wiring wording`);
    }
  }
  for (const id of PWR_IDS) {
    for (const locale of ['en', 'ar']) {
      assert.deepEqual(staleHits(embeddedText(id, locale), locale), [], `embedded ${id}/${locale} has no stale wiring wording`);
    }
  }
  // Negative control: an injected stale claim MUST be caught in both locales.
  assert.ok(staleHits('The panel is not wired: no route, no UI panel', 'en').length > 0);
  assert.ok(staleHits('موديل بس ومش موصول', 'ar').includes('مش موصول'));
  const tamperedEn = articleText('en').replace(
    'owner-only GET /api/v1/v7/power-recovery/readiness route',
    'not wired yet (no route, no UI panel)',
  );
  assert.notEqual(tamperedEn, articleText('en'), 'EN tamper control changes the text');
  assert.ok(staleHits(tamperedEn, 'en').length > 0, 'EN detector fires on the tampered article');
});

// ---------------------------------------------------------------------------
// 3. Contextual registry, embed equality, hook-ware truth
// ---------------------------------------------------------------------------
test('AUDIT-06 contextual registry: 46 sets / 101 pure entries / 39 PWR ids over 9 PWR sets; all read-only + no-action', () => {
  assert.equal(Object.keys(CONTEXTUAL_HELP_CONTENT).length, 46);
  assert.equal(CONTEXTUAL_HELP_ENTRIES.length, 101);
  assert.equal(PURE_ENTRIES.length, 101);
  assert.equal(PWR_CONTENT_IDS.length, 9);
  assert.equal(PWR_ENTRIES.length, 39);
  assert.equal(PWR_IDS.length, 39);
  assert.equal(new Set(PWR_ENTRIES.map((entry) => entry.helpId)).size, 39);

  for (const contentId of PWR_CONTENT_IDS) {
    const definition = CONTEXTUAL_HELP_CONTENT[contentId];
    assert.equal(definition.articleId, 'power-recovery');
    assert.equal(definition.slug, 'power-recovery');
    for (const locale of ['en', 'ar']) {
      const block = definition.locales[locale];
      assert.ok(block.title.trim());
      assert.ok(block.plainAnswer.trim());
      for (const section of ['what', 'when', 'how', 'prerequisites', 'scope', 'dataDestination', 'cost', 'effect', 'success', 'undo', 'recovery', 'irreversibility']) {
        assert.ok(typeof block.sections[section] === 'string' && block.sections[section].trim(), `${contentId}/${locale}/${section}`);
      }
      assert.ok(Array.isArray(block.examples) && block.examples.length > 0);
    }
  }

  // Powered help ids model-emitted by the pure model must resolve.
  for (const check of POWER_RECOVERY_CHECK_DEFINITIONS) assert.ok(PWR_IDS.includes(check.helpId), `check helpId ${check.helpId}`);
  for (const capability of POWER_RECOVERY_CAPABILITIES) assert.ok(PWR_IDS.includes(capability.helpId), `capability helpId ${capability.helpId}`);
  for (const state of POWER_RECOVERY_STATES) assert.ok(PWR_IDS.includes(`power-recovery.state.${state}`), `state helpId ${state}`);

  for (const entry of PWR_ENTRIES) {
    for (const locale of ['en', 'ar']) {
      const answer = answerContextualHelp({ helpId: entry.helpId, locale });
      assert.equal(answer.ok, true, `${entry.helpId}/${locale}`);
      assert.equal(answer.fallbackUsed, false);
      assert.equal(answer.capabilities.readOnly, true);
      assert.equal(answer.capabilities.noAction, true);
      assert.equal(answer.articleRef.articleId, 'power-recovery');
    }
  }

  // The source interactive metadata agrees with the pure registry.
  const interactive = HELP.interactiveEntries.filter((entry) => entry.articleId === 'power-recovery');
  assert.equal(interactive.length, 39);
  assert.deepEqual(uniqueSorted(interactive.map((entry) => entry.helpId)), PWR_IDS);
  for (const entry of interactive) {
    assert.equal(entry.readOnly, true);
    assert.equal(entry.noAction, true);
  }

  // Panel + readiness context actually say the route/panel are wired (EN + AR).
  for (const contentId of ['power-panel', 'power-readiness']) {
    for (const locale of ['en', 'ar']) {
      const block = CONTEXTUAL_HELP_CONTENT[contentId].locales[locale];
      assert.ok(block.plainAnswer.includes('/api/v1/v7/power-recovery/readiness'), `${contentId}/${locale} names the route`);
      assert.ok(block.plainAnswer.includes(locale === 'en' ? 'wired' : 'موصول'), `${contentId}/${locale} says wired`);
    }
  }
});

test('AUDIT-07 v3-client HELP_CONTEXTUAL embeds all 101 pure EN+AR answers exactly; tampered embed is detected', () => {
  assert.equal(Object.keys(EMBED).length, 101);
  assert.deepEqual(embedMismatches(EMBED), []);
  for (const entry of PURE_ENTRIES) {
    const en = answerContextualHelp({ helpId: entry.helpId, locale: 'en' });
    const ar = answerContextualHelp({ helpId: entry.helpId, locale: 'ar' });
    assert.equal(EMBED[entry.helpId].en.title, en.title);
    assert.equal(EMBED[entry.helpId].en.answer, en.plainAnswer);
    assert.equal(EMBED[entry.helpId].ar.title, ar.title);
    assert.equal(EMBED[entry.helpId].ar.answer, ar.plainAnswer);
  }
  for (const id of PWR_IDS) assert.ok(EMBED[id], `${id} embedded`);

  // Negative controls: one changed answer, or one deleted entry, must be flagged.
  const tampered = structuredClone(EMBED);
  tampered['power-recovery.panel'].en.answer += ' (not wired)';
  assert.deepEqual(embedMismatches(tampered), ['power-recovery.panel/en/answer']);
  const removed = structuredClone(EMBED);
  delete removed['power-recovery.readiness'];
  assert.ok(embedMismatches(removed).includes('power-recovery.readiness:missing'));
});

test('AUDIT-08 hook truth: 60 PWR specs / 37 triggers / 36 distinct PWR helpIds wired; exactly 3 ids unmapped; table matches validation', () => {
  assert.equal(HOOK_SPECS.length, 384);
  assert.equal(HOOK_SPECS.filter((spec) => spec.trigger === true).length, 132);
  assert.equal(new Set(HOOK_SPECS.map((spec) => spec.helpId)).size, 176);

  assert.equal(PWR_SPECS.length, 60);
  assert.equal(PWR_SPECS.filter((spec) => spec.trigger === true).length, 37);
  assert.equal(PWR_HOOK_IDS.length, 36);
  assert.deepEqual(UNMAPPED_ACTUAL, UNMAPPED);
  assert.equal(PWR_HOOK_IDS.every((id) => PWR_IDS.includes(id)), true, 'all PWR hooks map to a PWR helpId');
  for (const id of UNMAPPED) {
    assert.equal(PWR_HOOK_IDS.includes(id), false, `${id} has no rendered hook spec`);
    assert.ok(HELP.interactiveEntries.some((entry) => entry.helpId === id), `${id} is still an interactive entry`);
  }
  // The rendered hooks actually referenced by the Help test still exist.
  assert.ok(HOOK_SPECS.some((spec) => spec.selector === '[data-power-recovery-refresh]'));
  assert.ok(HOOK_SPECS.some((spec) => spec.selector === '[data-power-recovery-limits] > summary'));
  assert.ok(HOOK_SPECS.some((spec) => spec.selector === '[data-power-recovery-check="architecture"]'));
  assert.ok(HOOK_SPECS.some((spec) => spec.selector === '[data-power-recovery-capability="wake"]'));
  assert.ok(HOOK_SPECS.some((spec) => spec.selector === '[data-power-recovery-state="unreachable"]'));
  assert.ok(HOOK_SPECS.some((spec) => spec.helpId === 'power-recovery.matrix.intel'));

  assert.equal(VALIDATION.staticHookTable.expandedHookSpecs, 384);
  assert.equal(VALIDATION.staticHookTable.expandedTriggerSpecs, 132);
  assert.equal(VALIDATION.staticHookTable.expandedDistinctHelpIds, 176);
  assert.equal(VALIDATION.staticHookTable.pwrSpecs, 60);
  assert.equal(VALIDATION.staticHookTable.pwrTriggerSpecs, 37);
  assert.equal(VALIDATION.staticHookTable.pwrDistinctHelpIds, 36);
  assert.equal(VALIDATION.staticHookTable.embeddedHelpIds, 101);
});

// ---------------------------------------------------------------------------
// 4. H08 counts from the raw rows + hash pins
// ---------------------------------------------------------------------------
test('AUDIT-09 H08 inventory recomputed from the 1039 raw rows: 997 hooked / 42 missing / 95.96% / 164 ? triggers / RED', () => {
  assert.equal(ITEMS.length, H08_TOTAL);
  assert.equal(INVENTORY.inventory.controlCount, H08_TOTAL);
  assert.equal(INVENTORY.inventory.surfaceCount, 79);
  assert.equal(INVENTORY.inventory.surfaces.length, 79);

  const h08 = recomputeH08(ITEMS);
  assert.equal(h08.total, H08_TOTAL);
  assert.equal(h08.hooked, H08_HOOKED);
  assert.equal(h08.missing, H08_MISSING);
  assert.equal(h08.percent, H08_PERCENT);
  assert.equal(h08.questionMarks, H08_TRIGGERS);
  assert.equal(Number(((h08.hooked / h08.total) * 100).toFixed(2)), 95.96);
  assert.equal(h08.total - h08.hooked, h08.missing);

  // Re-derive every hook kind from the raw fields, not the aggregate count.
  for (const item of ITEMS) {
    const described = Array.isArray(item.ariaDescribedByHelpIds) && item.ariaDescribedByHelpIds.length > 0;
    assert.equal(Boolean(item.helpHookKind), Boolean(item.helpId) || (item.helpHookKind === 'aria-describedby' && described));
  }

  assert.equal(INVENTORY.counts.totalControls, h08.total);
  assert.equal(INVENTORY.counts.withHelpHook, h08.hooked);
  assert.equal(INVENTORY.counts.missingHelpHooks, h08.missing);
  assert.equal(INVENTORY.counts.helpHookCoveragePercent, h08.percent);
  assert.equal(INVENTORY.counts.status, 'RED');
  assert.equal(INVENTORY.counts.ok, false);
  assert.equal(INVENTORY.helpUi.questionMarkTriggerCount, H08_TRIGGERS);
  assert.equal(INVENTORY.helpUi.questionMarkHelpTriggers.length, H08_TRIGGERS);
  assert.equal(H08_LABEL_TRIGGERS.length, H08_TRIGGERS);
  assert.equal(H08_ACTION_TRIGGERS.length, H08_TRIGGERS);

  // Evidence hash pin + current source pin.
  assert.equal(sha256(readText(INVENTORY_PATH)), H08_INVENTORY_SHA);
  assert.equal(VALIDATION.pinnedInputs.h08InventorySha256, H08_INVENTORY_SHA);
  assert.equal(VALIDATION.pinnedInputs.v3ClientSha256, sha256(CLIENT));
  // w667: the evidence snapshot pin is historical; the live digest is pinned separately.
  assert.equal(VALIDATION.pinnedInputs.helpSourceSha256, SOURCE_SHA);
  assert.equal(sha256(HELP_RAW), CURRENT_SOURCE_SHA);
  assert.notEqual(VALIDATION.pinnedInputs.helpSourceSha256, sha256(HELP_RAW));
  assert.equal(VALIDATION.pinnedInputs.helpSourceVersion, '1.4.6');
  assert.equal(VALIDATION.pinnedInputs.helpSourceReviewed, false);
  assert.equal(VALIDATION.helpReview.reviewed, false);
  assert.equal(VALIDATION.helpReview.criticalPending ?? VALIDATION.helpReview.pendingCriticalArticles, 18);

  // Negative control: removing one helpHookKind from a hooked row must move the count.
  const tampered = structuredClone(ITEMS);
  const hookedIndex = tampered.findIndex((item) => item.helpHookKind);
  tampered[hookedIndex].helpHookKind = null;
  const changed = recomputeH08(tampered);
  assert.equal(changed.hooked, H08_HOOKED - 1);
  assert.equal(changed.missing, H08_MISSING + 1);
});

test('AUDIT-10 the v1.4.6 evidence JSON pins the same identity, wiring counts, H08 RED and no-GO limits; v1.4.5/v1.4.4 stay frozen', () => {
  assert.equal(V146_EVIDENCE.schema, 'shall.v10.helpPwrV146.v1');
  assert.equal(V146_EVIDENCE.reviewed, false);
  assert.equal(V146_EVIDENCE.releaseGoClaimed, false);
  assert.equal(V146_EVIDENCE.qualificationClaimed, false);
  assert.equal(V146_EVIDENCE.source.version, '1.4.6');
  assert.equal(V146_EVIDENCE.source.bytes, SOURCE_BYTES);
  assert.equal(V146_EVIDENCE.source.sha256, SOURCE_SHA);
  assert.equal(V146_EVIDENCE.source.semanticHash, SOURCE_SEMANTIC);
  assert.equal(V146_EVIDENCE.source.reviewed, false);
  assert.equal(V146_EVIDENCE.source.articles, 30);
  assert.equal(V146_EVIDENCE.source.criticalSafetyArticles, 18);
  assert.equal(V146_EVIDENCE.source.sectionsEn, 160);
  assert.equal(V146_EVIDENCE.source.sectionsAr, 160);
  assert.equal(V146_EVIDENCE.source.examples, 60);
  assert.equal(V146_EVIDENCE.source.interactiveEntries, 101);
  assert.equal(V146_EVIDENCE.source.errorCodes, 72);
  assert.equal(V146_EVIDENCE.source.flags, 20);
  assert.equal(V146_EVIDENCE.contextual.helpIds, 101);
  assert.equal(V146_EVIDENCE.contextual.pwrHelpIds, 39);
  assert.equal(V146_EVIDENCE.contextual.pwrWiredHelpIds, 36);
  assert.deepEqual(uniqueSorted(V146_EVIDENCE.contextual.pwrUnmappedHelpIds), UNMAPPED);
  assert.equal(V146_EVIDENCE.domHooks.embeddedHelpIds, 101);
  assert.equal(V146_EVIDENCE.domHooks.pwrHelpIds, 39);
  assert.equal(V146_EVIDENCE.domHooks.pwrWiredHelpIds, 36);
  assert.deepEqual(uniqueSorted(V146_EVIDENCE.domHooks.pwrUnmappedHelpIds), UNMAPPED);
  assert.equal(V146_EVIDENCE.domHooks.pwrHookSpecs, 60);
  assert.equal(V146_EVIDENCE.domHooks.pwrTriggerSpecs, 37);
  assert.equal(V146_EVIDENCE.domHooks.pwrDistinctHelpIds, 36);
  assert.equal(V146_EVIDENCE.domHooks.v3Client.sha256, V146_V3_SHA);
  assert.equal(V146_EVIDENCE.domHooks.appJs.sha256, sha256(APP));
  assert.equal(V146_EVIDENCE.h08.totalControls, H08_TOTAL);
  assert.equal(V146_EVIDENCE.h08.withHelpHook, H08_HOOKED);
  assert.equal(V146_EVIDENCE.h08.missingHelpHooks, H08_MISSING);
  assert.equal(V146_EVIDENCE.h08.helpHookCoveragePercent, H08_PERCENT);
  assert.equal(V146_EVIDENCE.h08.questionMarkTriggerCount, H08_TRIGGERS);
  assert.equal(V146_EVIDENCE.h08.status, 'RED');
  assert.equal(V146_EVIDENCE.review.reviewed, false);
  assert.equal(V146_EVIDENCE.review.pendingCriticalArticles, 18);
  assert.equal(V146_EVIDENCE.review.independentReview, '0/18');
  assert.equal(V146_EVIDENCE.review.coverageGate, 'RED');
  assert.equal(V146_EVIDENCE.review.benchmarkReviewed, false);
  assert.equal(V146_EVIDENCE.gate.coverageOk, false);
  assert.equal(V146_EVIDENCE.limits.noRealDevicePowerNetworkAction, true);
  assert.equal(V146_EVIDENCE.limits.noProbes, true);
  assert.equal(V146_EVIDENCE.limits.noCommandAction, true);
  assert.equal(V146_EVIDENCE.limits.noActionControls, true);
  assert.equal(V146_EVIDENCE.limits.noQualificationClaimed, true);
  assert.equal(V146_EVIDENCE.pinRefreshW635.by, 'w635-help-v146-fixes');
  assert.equal(V146_EVIDENCE.pinRefreshW635.helpSource.beforeVersion, '1.4.5');
  assert.equal(V146_EVIDENCE.pinRefreshW635.helpSource.version, '1.4.6');
  assert.equal(V146_EVIDENCE.pinRefreshW635.helpSource.afterSha256, SOURCE_SHA);
  assert.equal(V146_EVIDENCE.pinRefreshW635.v3Client.afterSha256, V146_V3_SHA);
  assert.equal(V146_EVIDENCE.sourceBefore.version, '1.4.5');

  // The v1.4.5 audit evidence snapshot was not rewritten by this v1.4.6 pass.
  assert.equal(V145_EVIDENCE.source.version, '1.4.5');
  assert.equal(V145_EVIDENCE.source.bytes, 605764);
  assert.equal(V145_EVIDENCE.source.sha256, 'd5ea50aa8d5f654503d7a0e9ce0b371de7adce160571c918f781e3f36f40a7d2');
  assert.equal(V145_EVIDENCE.source.semanticHash, '2565a68376a0ff772fd7c894cb799667f519d5f50505d8f94fdf87ce1a522d0c');
  assert.equal(V145_EVIDENCE.domHooks.v3Client.sha256, 'aa84a9219459d24b3dd082d63f519b0f512173e3fc799161e81ab9b03f6cb755');

  // The older v1.4.4 PWR evidence snapshot was not rewritten by v1.4.5 or v1.4.6.
  assert.equal(V144_EVIDENCE.source.version, '1.4.4');
  assert.equal(V144_EVIDENCE.source.bytes, 601828);
  assert.equal(V144_EVIDENCE.source.sha256, 'c4a50834d08819a8161b25aced3d0c2f43744c5eb8ff892a93e7dad8e9705181');
  assert.equal(V144_EVIDENCE.source.semanticHash, '12a655a39e68ce2a9b000ce8be3f135588d95cfb31133a399a93fae5e07f1c27');
});

// ---------------------------------------------------------------------------
// 5. Route handler: GET only, owner only, zero-argument reader
// ---------------------------------------------------------------------------
const OWNER_AUTH = Object.freeze({
  kind: 'session',
  principal: { userId: 'u_audit_owner', accountId: 'a_audit_owner', status: 'active' },
  session: { accountId: 'a_audit_owner' },
});
const NON_OWNER_AUTH = Object.freeze({
  kind: 'session',
  principal: { userId: 'u_audit_member', accountId: 'a_audit_member', status: 'active' },
  session: { accountId: 'a_audit_member' },
});

function auditReport(overrides = {}) {
  return { ...buildPowerRecoveryReport({ now: NOW }), ...overrides };
}

test('AUDIT-11 handler: 401 signed-out, 403 non-owner, 405 + Allow: GET for owner non-GET, 200 owner GET with a read-only no-store body', async () => {
  let readerCalls = 0;
  let readerArgs = null;
  const handler = createPowerRecoveryRouteHandler({
    readReport: (...args) => { readerCalls += 1; readerArgs = args; return auditReport(); },
    isOwner: (ctx) => ctx?.principal?.accountId === 'a_audit_owner',
  });

  for (const authContext of [null, undefined, { kind: 'session', principal: {}, session: {} }]) {
    const res = await handler({ method: 'GET', authContext });
    assert.equal(res.status, 401);
    assert.equal(readerCalls, 0);
  }
  assert.equal((await handler({ method: 'GET', authContext: null })).body.code, POWER_RECOVERY_ROUTE_ERROR_CODES.authRequired);
  assert.equal((await handler({ method: 'GET', authContext: { kind: 'session', principal: {}, session: {} } })).body.code, POWER_RECOVERY_ROUTE_ERROR_CODES.authInvalid);

  const nonOwner = await handler({ method: 'GET', authContext: NON_OWNER_AUTH });
  assert.equal(nonOwner.status, 403);
  assert.equal(nonOwner.body.code, POWER_RECOVERY_ROUTE_ERROR_CODES.notOwner);
  assert.equal(readerCalls, 0);

  // Owner check precedes the method check: a non-owner POST is 403, not 405.
  const nonOwnerPost = await handler({ method: 'POST', authContext: NON_OWNER_AUTH });
  assert.equal(nonOwnerPost.status, 403);
  assert.equal(readerCalls, 0);

  // A signed-out POST is 401 (auth checked first), not 405.
  const signedOutPost = await handler({ method: 'POST', authContext: null });
  assert.equal(signedOutPost.status, 401);
  assert.equal(readerCalls, 0);

  const ok = await handler({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(ok.status, 200);
  assert.equal(readerCalls, 1);
  assert.deepEqual(readerArgs, [], 'readReport is called with zero arguments');
  assert.equal(ok.headers['cache-control'], 'no-store');
  assert.equal(ok.body.schema, POWER_RECOVERY_ROUTE_SCHEMA);
  assert.equal(ok.body.version, POWER_RECOVERY_ROUTE_VERSION);
  assert.equal(ok.body.route.method, POWER_RECOVERY_ROUTE_METHOD);
  assert.equal(ok.body.route.path, POWER_RECOVERY_ROUTE_PATH);
  assert.equal(ok.body.readOnly, true);
  assert.equal(ok.body.actionsAvailable, false);
  assert.equal(ok.body.syntheticOnly, true);
  assert.equal(ok.body.probesPerformed, false);
  assert.equal(ok.body.verdict, 'untested');
  assert.equal(ok.body.actor.source, 'verified_session');
  assert.equal(ok.body.actor.accountId, 'a_audit_owner');
});

test('AUDIT-12 handler reads only method + authContext; query/body/headers/params/url/spoof getters never fire', async () => {
  let readerCalls = 0;
  const handler = createPowerRecoveryRouteHandler({ readReport: () => { readerCalls += 1; return auditReport(); }, isOwner: () => true });
  const seen = [];
  const trapped = new Proxy({ method: 'GET', authContext: OWNER_AUTH }, {
    get(target, property) {
      seen.push(String(property));
      return target[property];
    },
  });
  const res = await handler(trapped);
  assert.equal(res.status, 200);
  assert.equal(readerCalls, 1);
  assert.equal(seen.every((key) => key === 'method' || key === 'authContext'), true, `handler read unexpected fields: ${seen.join(',')}`);
  assert.ok(seen.includes('method') && seen.includes('authContext'));

  const request = { method: 'GET', authContext: OWNER_AUTH };
  for (const field of ['query', 'headers', 'body', 'url', 'params', 'powerRecoveryInput', 'now', 'owner', 'actor']) {
    Object.defineProperty(request, field, {
      enumerable: false,
      get() { throw new Error(`handler must not read request.${field}`); },
    });
  }
  const spoofed = await handler(request);
  assert.equal(spoofed.status, 200);
  assert.equal(spoofed.body.verdict, 'untested', 'a spoofed body/query can never inject facts or a verdict');
  assert.equal(spoofed.body.provenance.source, 'absent_default');
  assert.equal(spoofed.body.provenance.requestDerived, false);
});

test('AUDIT-13 unknown and non-GET methods for the owner are all 405 + Allow: GET; the reader never runs', async () => {
  let readerCalls = 0;
  const handler = createPowerRecoveryRouteHandler({ readReport: () => { readerCalls += 1; return auditReport(); }, isOwner: () => true });
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE', 'BREW', 'get']) {
    const res = await handler({ method, authContext: OWNER_AUTH });
    assert.equal(res.status, 405, `${method} must be 405`);
    assert.equal(res.body.code, POWER_RECOVERY_ROUTE_ERROR_CODES.methodNotAllowed);
    assert.equal(res.headers.allow, 'GET');
    assert.equal(res.body.report, undefined);
  }
  assert.equal(readerCalls, 0, 'a disallowed method never calls the reader');
  // Only the exact GET reaches the report.
  assert.equal((await handler({ method: 'GET', authContext: OWNER_AUTH })).status, 200);
  assert.equal(readerCalls, 1);
});

test('AUDIT-14 absent server input -> honest all-untested default (12 checks / 9 caps / 70 rows / 7 states / 5 models / unreachable)', () => {
  const report = buildPowerRecoveryReport({ now: NOW });
  assert.equal(report.readOnly, true);
  assert.equal(report.actionsAvailable, false);
  assert.equal(report.syntheticOnly, true);
  assert.equal(report.probesPerformed, false);
  assert.equal(report.asOf, ISO);
  assert.deepEqual(report.provenance, { source: 'absent_default', provided: false, requestDerived: false, probesPerformed: false });
  assert.equal(report.verdict, 'untested');
  assert.equal(report.readiness.verdict, 'untested');
  assert.equal(report.readiness.checks.length, 12);
  assert.equal(report.readiness.capabilities.length, 9);
  assert.equal(report.readiness.checks.every((check) => check.status === 'untested'), true);
  assert.equal(report.readiness.capabilities.every((capability) => capability.status === 'untested'), true);
  assert.equal(report.relay.status, 'untested');
  assert.equal(report.relay.usableForWake, false);
  assert.deepEqual(report.power, { acConnected: null, batteryPercent: null, present: null });
  assert.equal(report.powerState.state, 'unreachable');
  assert.equal(report.powerState.reason, 'no_fresh_evidence');
  assert.equal(report.powerState.confidence, 'unknown');
  assert.equal(report.powerState.probesPerformed, false);

  assert.deepEqual(report.matrix.summary, {
    models: 5, scenariosPerModel: 14, totalRows: 70, supported: 0, unsupported: 0, untested: 70,
  });
  assert.equal(report.matrix.rows.length, 70);
  assert.equal(report.matrix.rows.every((row) => row.status === 'untested' && row.recoveryMs === null && row.dataLoss === null), true);
  assert.equal(POWER_RECOVERY_MODELS.length, 5);
  assert.equal(POWER_RECOVERY_STATES.length, 7);
  assert.equal(POWER_RECOVERY_CHECK_DEFINITIONS.length, 12);
  assert.equal(POWER_RECOVERY_CAPABILITIES.length, 9);

  const intel = report.models.find((model) => model.id === 'macbook-pro-16-2019-intel');
  assert.equal(intel.modelIdentifier, 'MacBookPro16,1');
  assert.equal(intel.architecture, 'x86_64');
  assert.equal(intel.status, 'untested');
  assert.equal(intel.untested, 14);
  assert.equal(intel.supported, 0);
  assert.equal(intel.inheritsAppleSiliconStartupBehavior, false);
  assert.equal(report.models.every((model) => model.status === 'untested'), true);

  // The route's own report has the same honest default.
  assert.equal(report.limits.syntheticOnly, true);
  assert.equal(report.limits.probesPerformed, false);
  assert.equal(report.limits.realPowerActions, 0);
  assert.equal(report.limits.publicPortsAllowed, false);
  // A valid owner GET without server input keeps the all-untested default.
  assert.equal(JSON.stringify(report).includes('"verdict":"ready"'), false);
});

// ---------------------------------------------------------------------------
// 6. Static guard rails: no probes / actions / polling / writes
// ---------------------------------------------------------------------------
test('AUDIT-15 wiring + pure model + app.js + PWR UI slice contain no probe, action, scheduler or polling path', () => {
  // Wiring module: only the pure evaluator import, no probe I/O, no timers.
  assert.equal((WIRING.match(/^import\s/gm) ?? []).length, 1);
  assert.ok(WIRING.includes("from '../../../packages/shall-product/src/powerRecovery.js'"));
  assert.equal(/from ['"](node:)?(fs|child_process|http|https|net|dns|os|tls)['"]/.test(WIRING), false);
  assert.equal(/\b(fetch|exec|execFile|spawn|execSync|spawnSync|setInterval|setTimeout)\s*\(/.test(WIRING), false);
  assert.equal(/\bDate\.now\b/.test(WIRING), false);
  assert.equal(/app\.(post|put|patch|delete)\s*\(/.test(WIRING), false);
  assert.ok(WIRING.includes('app.all(POWER_RECOVERY_ROUTE_PATH'));
  assert.ok(WIRING.includes('actionsAvailable: false'));
  assert.ok(WIRING.includes('probesPerformed: false'));
  assert.ok(WIRING.includes('requestDerived: false'));
  assert.ok(WIRING.includes('await readReport()'));
  assert.equal(WIRING.includes('/power-recovery/execute'), false);

  // Pure model: zero imports, no I/O, no timer, no probe.
  assert.equal(/^\s*import\s/m.test(MODEL), false);
  assert.equal(/\brequire\s*\(/.test(MODEL), false);
  assert.equal(/\b(fetch|exec|execFile|spawn|execSync|spawnSync|setInterval|setTimeout)\s*\(/.test(MODEL), false);
  assert.equal(/\bDate\.now\b|\bMath\.random\b/.test(MODEL), false);
  assert.ok(MODEL.includes('zero imports'));

  // app.js: exactly one power-recovery registration + no mutating route.
  assert.equal((APP.match(/registerV7PowerRecoveryRoute\(app/g) ?? []).length, 1);
  assert.ok(APP.includes('registerV7PowerRecoveryRoute(app, { powerRecoveryInput, now: v7NowFn, isOwner: authIsInstanceOwner })'));
  assert.equal(/app\.(post|put|patch|delete)\(\s*['"]\/api\/v1\/v7\/power-recovery/.test(APP), false);
  assert.equal(APP.includes("'/api/v1/v7/power-recovery/readiness'"), false, 'app.js carries no second route literal');
  // Default-deny for non-owner signed-in principals; the route is not allowlisted.
  assert.ok(AUTH_GATE.includes('this route is restricted to the instance owner until per-principal authorization is wired'));
  assert.equal(AUTH_GATE.includes("path === '/api/v1/v7/power-recovery/readiness'"), false, 'no non-owner allowlist branch for PWR');

  // v3-client PWR UI slice: one constant path, GET-only api() call, no timers, no writes.
  const sliceStart = CLIENT.indexOf('// V10 PWR-01/03/05/09 — My Devices');
  assert.ok(sliceStart > 0);
  const sliceEnd = CLIENT.indexOf('async function createPairingCode()', sliceStart);
  assert.ok(sliceEnd > sliceStart);
  const slice = CLIENT.slice(sliceStart, sliceEnd);
  assert.equal(slice.includes('setInterval'), false);
  assert.equal(slice.includes('setTimeout'), false);
  assert.equal(/\bpost\(|\bpatch\(|\bfetch\(/.test(slice), false);
  assert.equal(slice.includes('data-power-recovery-action'), false);
  assert.equal(slice.includes('/power-recovery/execute'), false);
  assert.equal([...slice.matchAll(/\/api\/v1\/v7\/power-recovery\/readiness/g)].length >= 1, true);

  const buttons = slice.match(/<button\b[^>]*>/g) ?? [];
  assert.equal(buttons.length, 2, 'only the error-retry and toolbar refresh buttons exist');
  for (const button of buttons) assert.ok(button.includes('data-power-recovery-refresh="1"'));

  assert.ok(CLIENT.includes("const POWER_RECOVERY_ROUTE = '/api/v1/v7/power-recovery/readiness';"));
  assert.ok(CLIENT.includes('try { data = await api(POWER_RECOVERY_ROUTE); } catch (caught) { error = caught; }'));
  assert.ok(CLIENT.includes('function refreshPowerRecovery() { return loadPowerRecovery(); }'));
  assert.ok(CLIENT.includes("else if (state.view === 'remote') { await loadRemote(); loadPowerRecovery().catch(() => {}); }"));
  assert.ok(CLIENT.includes("if (t.dataset.powerRecoveryRefresh !== undefined) { refreshPowerRecovery().catch(() => {}); return; }"));
  assert.equal(CLIENT.includes('post(POWER_RECOVERY_ROUTE'), false);
  assert.equal(CLIENT.includes('patch(POWER_RECOVERY_ROUTE'), false);
  // loadPowerRecovery() occurs exactly three times: its definition, the
  // on-open branch, and the explicit Refresh wrapper.
  assert.equal((CLIENT.match(/\bloadPowerRecovery\(\)/g) ?? []).length, 3);
});

test('AUDIT-16 UI contract: on-open GET, owner-only skip, strict response validation, explicit Refresh + current-view reload, no polling', () => {
  const fnStart = CLIENT.indexOf('async function loadPowerRecovery() {');
  const fnEnd = CLIENT.indexOf('function refreshPowerRecovery()', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const loadFn = CLIENT.slice(fnStart, fnEnd);
  assert.ok(loadFn.includes('if (!ownerOnlyUiAllowed()) {'));
  assert.ok(loadFn.indexOf('ownerOnlyUiAllowed()') < loadFn.indexOf('await api(POWER_RECOVERY_ROUTE)'), 'owner check happens before the fetch');
  assert.ok(loadFn.includes('if (ui.loading) return false;'));
  assert.ok(loadFn.includes("if (error.status === 401) ui.blocked = 'signed_out';"));
  assert.ok(loadFn.includes("else if (error.status === 403) ui.blocked = 'owner';"));
  assert.ok(loadFn.includes('const view = powerRecoveryView(data);'));
  assert.ok(loadFn.includes("if (!view) {"));
  assert.equal(loadFn.includes('setInterval'), false);
  assert.equal(loadFn.includes('setTimeout'), false);
  assert.equal(loadFn.includes('fetch('), false);

  const viewStart = CLIENT.indexOf('function powerRecoveryView(data) {');
  const viewEnd = CLIENT.indexOf('function powerRecoverySectionState(d)', viewStart);
  const viewFn = CLIENT.slice(viewStart, viewEnd);
  assert.ok(viewFn.includes('data.readOnly !== true || data.actionsAvailable !== false'));
  assert.ok(viewFn.includes('data.syntheticOnly !== true || data.probesPerformed !== false'));
  assert.ok(viewFn.includes("readiness.schema !== 'shall.powerRecovery.readiness.v1'"));
  assert.ok(viewFn.includes('if (!Array.isArray(readiness.checks) || !Array.isArray(readiness.capabilities)) return null;'));

  // A writable/probed payload is rejected by the exact predicate the UI uses.
  const valid = buildPowerRecoveryReport({ now: NOW });
  assert.equal(valid.readOnly, true);
  for (const patch of [{ readOnly: false }, { actionsAvailable: true }, { probesPerformed: true }, { syntheticOnly: false }]) {
    const tampered = { ...valid, ...patch };
    const rejected = !(tampered.readOnly === true && tampered.actionsAvailable === false && tampered.syntheticOnly === true && tampered.probesPerformed === false);
    assert.equal(rejected, true, `UI predicate rejects ${JSON.stringify(patch)}`);
  }

  // Owner gating: a positively identified signed-in non-owner is skipped
  // without a request; signed-out is blocked from view loading by auth state.
  const ownerStart = CLIENT.indexOf('function ownerOnlyUiAllowed() {');
  const ownerFn = CLIENT.slice(ownerStart, CLIENT.indexOf('function authPhaseLabel()', ownerStart));
  assert.ok(ownerFn.includes("a.phase === 'signed_in' && a.user && a.user.isInstanceOwner === false"));
  assert.ok(CLIENT.includes('function authContentAllowed() { return !state.auth.blocked && !state.auth.locked; }'));
  assert.ok(CLIENT.includes('async function loadCurrentView() {'));
  assert.ok(CLIENT.includes('if (!authContentAllowed()) return;'));
});

// ---------------------------------------------------------------------------
// 7. W634 findings — FIXED in Help v1.4.6 (w635); code invariants still pinned
// ---------------------------------------------------------------------------
test('FINDING F1 FIXED in v1.4.6 (Low, doc accuracy): pure evaluator sub-reports are frozen, route response and parsed panel JSON are NOT — v1.4.6 says read-only JSON reports, not deep-frozen transport', async () => {
  const pure = evaluatePowerReadiness({}, { now: NOW });
  assert.equal(Object.isFrozen(pure), true, 'pure readiness report is frozen');
  assert.equal(Object.isFrozen(pure.checks[0]), true, 'pure readiness nested rows are frozen');

  const report = buildPowerRecoveryReport({ now: NOW });
  assert.equal(Object.isFrozen(report.readiness), true, 'sub-report from the pure evaluator is frozen');
  assert.equal(Object.isFrozen(report), false, 'the assembled route report object is not frozen');

  const handler = createPowerRecoveryRouteHandler({ readReport: () => report, isOwner: () => true });
  const res = await handler({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(res.status, 200);
  assert.equal(Object.isFrozen(res.body), false, 'handler jsonClone returns a plain object');
  assert.equal(Object.isFrozen(res.body.readiness), false, 'nested route JSON is not frozen');
  assert.equal(Object.isFrozen(res.body.matrix.rows[0]), false, 'nested route matrix rows are not frozen');

  const panelData = JSON.parse(JSON.stringify(res.body));
  assert.equal(Object.isFrozen(panelData), false, 'JSON.parse in the browser can never be frozen');
  assert.equal(Object.isFrozen(panelData.readiness), false);

  // v1.4.6 wording is fixed for both locales.
  const enEffect = CONTEXTUAL_HELP_CONTENT['power-panel'].locales.en.sections.effect;
  assert.equal(enEffect.includes('deep-frozen'), false, 'EN power-panel effect no longer claims deep-frozen transport');
  assert.ok(enEffect.includes('read-only JSON reports'), 'EN effect says read-only JSON reports');
  assert.ok(enEffect.includes('sub-reports are frozen server-side'), 'EN effect states the frozen pure sub-reports truth');
  assert.ok(enEffect.includes('HTTP JSON response body is a plain cloned object'), 'EN effect states the route body is plain JSON');
  assert.ok(enEffect.includes('JSON.parse data is not frozen'), 'EN effect states browser-parsed data is not frozen');
  const arEffect = CONTEXTUAL_HELP_CONTENT['power-panel'].locales.ar.sections.effect;
  assert.equal(arEffect.includes('تقارير ⁨JSON⁩ مجمّدة'), false, 'AR power-panel effect no longer claims frozen transport');
  assert.ok(arEffect.includes('تقارير ⁨JSON⁩ للقراءة فقط'), 'AR effect says read-only JSON reports');
  assert.ok(arEffect.includes('مجمّدة على السيرفر'), 'AR effect keeps the frozen pure sub-reports truth');
  assert.ok(arEffect.includes('مش مجمّدة'), 'AR effect states the parsed copy is not frozen');
  assert.equal(CONTEXTUAL_SRC.includes('The read-only panel and route return deep-frozen JSON reports'), false);
  assert.ok(CONTEXTUAL_SRC.includes('The read-only panel and route return read-only JSON reports'));
  // The separate pure-readiness effect still correctly describes the pure evaluator's frozen return.
  assert.ok(CONTEXTUAL_HELP_CONTENT['power-readiness'].locales.en.sections.effect.includes('deep-frozen JSON report'));
});

test('FINDING F2 FIXED in v1.4.6 (Low, wayfinding): the rendered nav label/heading is Remote Control and Help now says Remote Control → Device Power & Recovery (EN+AR)', () => {
  // Rendered labels are unchanged: no rendered "My Devices" nav label exists.
  assert.ok(CLIENT.includes("{ id: 'remote', label: 'Remote Control', icon: '⌁' }"));
  assert.ok(CLIENT.includes('<h2>Remote Control</h2>'));
  assert.equal(CLIENT.includes("label: 'My Devices'"), false, 'no rendered My Devices nav label exists');
  const renderRemoteStart = CLIENT.indexOf('function renderRemote() {');
  const renderRemoteEnd = CLIENT.indexOf('// ---------------------------------------------------------------------------\n// V10 PWR-01/03/05/09', renderRemoteStart);
  assert.ok(renderRemoteStart > 0 && renderRemoteEnd > renderRemoteStart);
  assert.ok(CLIENT.slice(renderRemoteStart, renderRemoteEnd).includes('${powerRecoveryPanelHtml()}'), 'panel is inside renderRemote()');
  assert.ok(CLIENT.includes("else if (state.view === 'remote') { await loadRemote(); loadPowerRecovery().catch(() => {}); }"));

  // v1.4.6 contextual EN+AR wayfinding is corrected.
  assert.ok(CONTEXTUAL_HELP_CONTENT['power-panel'].locales.en.sections.what.includes('Remote Control → Device Power & Recovery'));
  assert.ok(CONTEXTUAL_HELP_CONTENT['power-readiness'].locales.en.sections.prerequisites.includes('Open the report from Remote Control → Device Power & Recovery'));
  assert.equal(CONTEXTUAL_HELP_CONTENT['power-panel'].locales.en.sections.what.includes('My Devices'), false);
  assert.equal(CONTEXTUAL_HELP_CONTENT['power-readiness'].locales.en.sections.prerequisites.includes('My Devices'), false);
  assert.ok(stripBidi(CONTEXTUAL_HELP_CONTENT['power-panel'].locales.ar.sections.what).includes('Remote Control'));
  assert.ok(stripBidi(CONTEXTUAL_HELP_CONTENT['power-readiness'].locales.ar.sections.prerequisites).includes('Remote Control'));
  assert.equal(stripBidi(CONTEXTUAL_HELP_CONTENT['power-panel'].locales.ar.sections.what).includes('My Devices'), false);
  assert.equal(stripBidi(CONTEXTUAL_HELP_CONTENT['power-readiness'].locales.ar.sections.prerequisites).includes('My Devices'), false);

  // The article and every PWR contextual set / embedded PWR answer dropped the
  // stale My Devices wayfinding in EN and AR (other product copy is untouched).
  for (const locale of ['en', 'ar']) {
    assert.ok(articleText(locale).includes('Remote Control'));
    assert.equal(articleText(locale).includes('My Devices'), false, `article/${locale} has no stale My Devices wayfinding`);
    for (const contentId of PWR_CONTENT_IDS) {
      assert.equal(contentText(contentId, locale).includes('My Devices'), false, `${contentId}/${locale} has no stale My Devices wayfinding`);
    }
    for (const id of PWR_IDS) {
      assert.equal(embeddedText(id, locale).includes('My Devices'), false, `${id}/${locale} embed has no stale My Devices wayfinding`);
    }
  }
  assert.ok(articleText('en').includes('Remote Control → Device Power & Recovery'));
});

test('FINDING F3 FIXED in v1.4.6 (Low, absolute wording): GET on open, explicit Refresh and current-view reload — no timer or polling', () => {
  const how = CONTEXTUAL_HELP_CONTENT['power-panel'].locales.en.sections.how;
  assert.ok(how.includes('when the current view reloads'));
  assert.ok(how.includes('explicit Refresh'));
  assert.equal(how.includes('only when you press Refresh'), false, 'absolute Refresh-only wording is gone');
  assert.ok(how.includes('no timer or polling'));
  const howAr = stripBidi(CONTEXTUAL_HELP_CONTENT['power-panel'].locales.ar.sections.how);
  assert.ok(howAr.includes('العرض الحالي يعيد التحميل'));
  assert.equal(howAr.includes('مرة تانية بس لما تدوس'), false, 'absolute AR Refresh-only wording is gone');
  assert.ok(howAr.includes('مفيش مؤقت ولا polling'));
  const articleEn = articleText('en');
  assert.ok(articleEn.includes('when the current view reloads'));
  assert.equal(articleEn.includes('only when you press Refresh'), false);
  const articleAr = articleText('ar');
  assert.ok(articleAr.includes('العرض الحالي يعيد التحميل'));
  for (const contentId of PWR_CONTENT_IDS) {
    for (const locale of ['en', 'ar']) {
      const text = contentText(contentId, locale);
      assert.equal(/only when you press Refresh/i.test(text), false, `${contentId}/${locale} has no absolute Refresh-only claim`);
    }
  }

  // Actual code path (unchanged): applyRouteChange (any accepted route change,
  // including a project/workspace switch) always calls loadCurrentView; the
  // remote branch then calls loadPowerRecovery again without any Refresh click.
  const applyStart = CLIENT.indexOf('async function applyRouteChange(previous, next) {');
  const applyBody = CLIENT.slice(applyStart, CLIENT.indexOf('async function navigateAction(action)', applyStart));
  assert.ok(applyBody.includes('await loadCurrentView();'), 'applyRouteChange reloads the view');
  assert.ok(CLIENT.includes('async function navigateAction(action) {'));
  // W877 added the Operations Center overlay on top of the route. Re-entering
  // the same route still reloads the current view exactly once: when the
  // overlay was open, navigateAction's routesEqual branch closes it, re-reads
  // the underlying view itself and returns { changed: false, opsClosed: true }
  // so setView must not issue a second duplicate read. No polling is added.
  const navStart = CLIENT.indexOf('async function navigateAction(action) {');
  const navBody = CLIENT.slice(navStart, CLIENT.indexOf('// Browser Back/Forward:', navStart));
  assert.ok(
    navBody.includes('await loadCurrentView();\n      return { changed: false, opsClosed: true };'),
    'closing the Operations Center overlay on a same-route navigation re-reads the underlying view once',
  );
  const setViewStart = CLIENT.indexOf('async function setView(view, { keepSidebar = false } = {}) {');
  assert.ok(setViewStart > 0, 'setView is present');
  const setViewBody = CLIENT.slice(setViewStart, CLIENT.indexOf('function writeRouteUrl(', setViewStart));
  assert.equal(
    (setViewBody.match(/\bif \(result && !result\.changed && !result\.opsClosed\) await loadCurrentView\(\);/g) ?? []).length,
    1,
    're-entering the same view reloads it once (skipping only the reload navigateAction already performed for an Operations Center close)',
  );
  assert.equal(
    setViewBody.includes('if (result && !result.changed) await loadCurrentView();'),
    false,
    'the pre-W877 unconditional reload is gone (it would double-read after an Operations Center close)',
  );
  assert.ok(CLIENT.includes('await applyRouteChange(before.route, next.route);'), 'route changes go through applyRouteChange');
  assert.ok(CLIENT.includes("else if (state.view === 'remote') { await loadRemote(); loadPowerRecovery().catch(() => {}); }"));
  // Still no polling timer: only the load-on-open branch and explicit Refresh call loadPowerRecovery.
  assert.equal((CLIENT.match(/\bloadPowerRecovery\(\)/g) ?? []).length, 3);
  const sliceStart = CLIENT.indexOf('// V10 PWR-01/03/05/09 — My Devices');
  const sliceEnd = CLIENT.indexOf('async function createPairingCode()', sliceStart);
  const slice = CLIENT.slice(sliceStart, sliceEnd);
  assert.equal(slice.includes('setInterval'), false);
  assert.equal(slice.includes('setTimeout'), false);
});
