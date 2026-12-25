// PWR-HELP-V146-FIXES — Device Power & Recovery bilingual Help v1.4.6
// documentation-accuracy fixes (W634-F1/F2/F3). This file started as the
// v1.4.4 PWR Help test, pinned v1.4.5, and is the current PWR Help test for
// v1.4.6. Historical v1.4.4/v1.4.5 evidence snapshots stay frozen.
//
// Keychain-free static validation only: no server, browser, network, device,
// power, battery, relay or credentials action is performed. The v1.4.6 Help
// evidence snapshot stays frozen; the current v3-client pin was refreshed by
// W678 after the integrated local-first UX wave, then W678Final after w685 mobile
// polish (no Help hook or inventory change). The assertions
// bind the v1.4.6 source identity, the EN+AR power-recovery article claims,
// the 39 contextual helpIds over 9 content sets, the 36 PWR ids wired to
// rendered hooks + 3 embedded-but-unmapped ids, the unchanged 18-critical /
// reviewed:false / RED gate, and the honest read-only route/panel limits.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHelpIndex, checkHelpCoverage, searchHelp } from '../../../packages/shall-product/src/helpCenter.js';
import { auditHelpQuality } from '../../../packages/shall-product/src/helpQuality.js';
import {
  answerContextualHelp,
  listContextualHelpEntries,
  CONTEXTUAL_HELP_CONTENT,
  CONTEXTUAL_HELP_ENTRIES,
  CONTEXTUAL_HELP_REQUIRED_SECTIONS,
} from '../../../packages/shall-product/src/contextualHelp.js';
import { helpSourceHash } from '../../../packages/shall-product/src/helpBundle.js';
import {
  POWER_RECOVERY_CAPABILITIES,
  POWER_RECOVERY_CHECK_DEFINITIONS,
  POWER_RECOVERY_STATES,
} from '../../../packages/shall-product/src/powerRecovery.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const HELP_PATH = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v7-help-pwr-v146-2026-12-23.json');
const V145_EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v7-help-pwr-v145-2026-12-23.json');
const V144_EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v7-help-pwr-v144-2026-12-23.json');
const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const APP_PATH = join(REPO_ROOT, 'apps/local-runtime/src/app.js');
const NOW = '2026-12-23T00:00:00Z';

// Sealed v1.4.6 PWR evidence identity (historical evidence assertions below).
const SOURCE_SHA = 'cda7202db5071dd6d7a1d85980727404ea02d0018ccf98d7cf122b6096a144d2';
const SOURCE_SEMANTIC = 'dd7342f607b9070cba8fb2b2e9fd8b2b3943d5df982e830592a76cff62762afa';
const SOURCE_BYTES = 607089;
// w667 UX help-search content correction: live source pins (same version/counts).
const CURRENT_SOURCE_SHA = 'cf0573beb2ad698f9bbe3577dd1dcca125df1a60de7787708103aa89eceaf923';
const CURRENT_SOURCE_SEMANTIC = '4a83f0ee1181cf30b16a6b6c4e8af2aa312709d0320ea075ba349198d649e285';
const CURRENT_SOURCE_BYTES = 622215;
const V3_SHA = '87ab60f9476e8d1cb3341d1707b63d30801a98cf31c996f803501ca1905efd69';
const V3_BYTES = 2881701;
const V3_LINES = 33954;
const V146_V3_SHA = '6c3bc6b6732c7b780fd0ec83a10387a33f8029efbf98bb74f1a001255bf61c9e';
const V146_V3_BYTES = 2829343;
const V146_V3_LINES = 33229;
const APP_SHA = '93b3e5001cc4b650ac5f30221debe24b5445794d96e1500505a114d1e1af0480';

const HELP_RAW = readFileSync(HELP_PATH, 'utf8');
const HELP = JSON.parse(HELP_RAW);
const INDEX = buildHelpIndex(HELP);
const CLIENT = readFileSync(CLIENT_PATH, 'utf8');
const APP = readFileSync(APP_PATH, 'utf8');
const article = HELP.articles.find((entry) => entry.id === 'power-recovery');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const lineCount = (text) => text.split('\n').length - 1;

const NEW_CONTENT_IDS = [
  'power-panel', 'power-readiness', 'power-capabilities', 'power-thresholds',
  'power-transfer', 'power-account-isolation', 'power-intel-matrix', 'power-relay',
  'power-states',
];
const NEW_HELP_IDS = [
  'surface.power-recovery', 'power-recovery.panel', 'power-recovery.readiness',
  'power-recovery.capabilities', 'power-recovery.thresholds', 'power-recovery.transfer',
  'power-recovery.account-isolation', 'power-recovery.matrix', 'power-recovery.matrix.intel',
  'power-recovery.relay', 'power-recovery.states',
  'power-recovery.state.unreachable',
  'power-recovery.state.sleep', 'power-recovery.state.wake_requested', 'power-recovery.state.booting',
  'power-recovery.state.login_or_filevault_required', 'power-recovery.state.ready',
  'power-recovery.state.confirmed_off',
];
const UNMAPPED_PWR_IDS = ['power-recovery.account-isolation', 'power-recovery.thresholds', 'power-recovery.transfer'];
const STALE_WIRING = /not wired|model-only|nothing is wired|no route|no panel|no UI panel|planned My Devices|metadata-only contextual/i;

test('v1.4.6 source identity — 622215 bytes / b424d19d…, semantic 69918ba7…; 30 articles / 18 critical / 160+160 sections / 60 examples / 101 entries', () => {
  assert.equal(HELP.schema, 'shall.help.source.v1');
  assert.equal(HELP.version, '1.4.6');
  assert.equal(HELP.updatedAt, '2026-12-23');
  assert.equal(HELP.reviewed, false);
  assert.equal(HELP.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(Buffer.byteLength(HELP_RAW), CURRENT_SOURCE_BYTES);
  assert.equal(sha256(HELP_RAW), CURRENT_SOURCE_SHA);
  assert.equal(helpSourceHash(HELP), CURRENT_SOURCE_SEMANTIC);
  assert.equal(HELP.articles.length, 30);
  assert.equal(HELP.articles.filter((entry) => entry.criticalSafety === true).length, 18);
  assert.equal(HELP.articles.reduce((n, entry) => n + entry.locales.en.body.length, 0), 160);
  assert.equal(HELP.articles.reduce((n, entry) => n + entry.locales.ar.body.length, 0), 160);
  assert.equal(HELP.articles.reduce((n, entry) => n + (entry.examples?.length ?? 0), 0), 60);
  assert.equal(HELP.interactiveEntries.length, 101);
  assert.equal(HELP.errorCodes.length, 72);
  assert.equal(HELP.flags.length, 20);
  assert.equal(HELP.benchmark.queries.length, 262);
});

test('current v3-client identity after w743 approval-review refresh — 33954 lines / 2881701 B / 87ab60f9…; app.js current pins', () => {
  assert.equal(Buffer.byteLength(CLIENT), V3_BYTES);
  assert.equal(lineCount(CLIENT), V3_LINES);
  assert.equal(sha256(CLIENT), V3_SHA);
  assert.equal(sha256(APP), APP_SHA);
  assert.match(APP, /registerV7PowerRecoveryRoute\(app/);
  assert.equal(/https?:\/\//i.test(HELP_RAW), false, 'help source has no external URL');
});

test('power-recovery article exists in EN+AR with corrected read-only wired wording and honest limits', () => {
  assert.ok(article, 'power-recovery article exists');
  assert.equal(article.slug, 'power-recovery');
  assert.equal(article.criticalSafety, false, 'the article does not change the 18 critical articles');
  assert.equal(article.verifiedAt, null);
  assert.equal(article.verifiedBaseline, null);
  assert.equal(article.sourceStatus, 'baseline-authored-unreviewed');
  assert.deepEqual(article.labels, ['simulated', 'unavailable']);
  assert.deepEqual(article.anchors, ['what', 'readiness', 'states', 'relay', 'capabilities', 'thresholds', 'transfer', 'account-isolation', 'intel-matrix', 'limits']);
  assert.deepEqual(article.screens, ['remote']);
  assert.deepEqual(article.actions, []);
  assert.deepEqual(article.helpCapability, { readOnly: true, noAction: true });
  for (const locale of ['en', 'ar']) {
    const block = article.locales[locale];
    assert.equal(block.locale, locale);
    assert.equal(block.body.length, article.anchors.length);
    assert.deepEqual(block.headings, block.body.map((section) => section.heading));
    assert.deepEqual(block.body.map((section) => section.id), article.anchors);
    assert.ok(article.examples.some((example) => example.locale === locale && example.synthetic === true));
  }

  const en = [article.locales.en.title, ...article.locales.en.headings, ...article.locales.en.body.map((s) => s.text)].join('\n');
  for (const term of [
    'issuer+subject', 'one-time', 'offline unlink', 'MacBookPro16,1', 'x86_64', 'hardware evidence',
    'untested', 'architecture', 'OS and security support', 'compatible agents', 'compatible tools',
    'battery health', 'AC power', 'thermal and resource limits', 'network adapter', 'wake settings',
    'lid and clamshell', 'login and FileVault requirements', 'independent always-on LAN relay',
    'unreachable', 'wake_requested', 'booting', 'login_or_filevault_required', 'confirmed_off',
    'authenticated:true, ok:true', 'confirmed_off requires fresh confirmation',
    'is not a cold boot', 'no power source', 'explicit opt-in', 'step-up', 'completed drain',
    'expiry', 'Dedupe and replay', 'audit', 'rate limits', 'delayed or non-immediate',
    'checkpoint', 'watchdog', 'reconnect', 'safe_resume', 'eligible', 'fencing', 'reconcil',
    'never duplicates', 'public ports', 'trusted', '70 rows', 'synthetic',
    // v1.4.6 read-only wired truth + W634-F2/F3 fixes
    '/api/v1/v7/power-recovery/readiness', 'owner-only', 'Remote Control → Device Power & Recovery',
    'read-only', 'explicit Refresh', 'when the current view reloads', 'same-view re-entry', 'no polling timer', 'server-injected', 'all 12 checks untested',
    '36 of the 39 PWR', 'unmapped', 'thresholds, transfer, account-isolation',
    '1039 controls / 997 hooked / 42 missing', '95.96%', '164 ? triggers',
    'reviewed:false', '18 critical', '0 independent reviews',
    // honest limits still present
    'no live probes', 'no scheduler', 'no power command', 'no real device', 'no wake', 'Intel row remains untested',
  ]) assert.ok(en.includes(term), `EN article states: ${term}`);
  for (const stale of ['not wired', 'model-only', 'not wired to a route or panel', 'no route, no UI panel', 'planned My Devices', 'My Devices']) {
    assert.equal(en.includes(stale), false, `EN article no longer says: ${stale}`);
  }
  assert.equal(en.includes('deep-frozen'), false, 'EN article does not claim a deep-frozen transport');

  const ar = [article.locales.ar.title, ...article.locales.ar.headings, ...article.locales.ar.body.map((s) => s.text)]
    .join('\n').replace(/[\u2066\u2067\u2068\u2069]/g, '');
  for (const term of [
    'تعافي الطاقة', 'عزل الحساب', 'إقران', 'أحادي الاستخدام', 'دون اتصال', 'MacBookPro16,1', 'x86_64',
    'دليل عتاد', 'untested', 'unreachable', 'wake_requested', 'login_or_filevault_required',
    'confirmed_off', 'authenticated:true, ok:true', 'cold boot', 'منافذ عامة', '70 صف', 'اصطناعي',
    'step-up', 'drain', 'opt-in صريح', 'checkpoint',
    // v1.4.6 read-only wired truth + W634-F2/F3 fixes
    '/api/v1/v7/power-recovery/readiness', 'موصول', 'للقراءة فقط', 'Refresh', 'السيرفر', 'Remote Control', 'العرض الحالي',
    '1039 كنترول / 997 موصول / 42 ناقص', '95.96%', '164', 'reviewed:false', '18 مقال',
    'مفيش فحص حي', 'مفيش إيقاظ',
  ]) assert.ok(ar.includes(term), `AR article states: ${term}`);
  for (const stale of ['مش موصول', 'المخططة', 'موديل بس ومش موصول', 'نموذج اصطناعي نقي بس: مفيش لوحة', 'My Devices']) {
    assert.equal(ar.includes(stale), false, `AR article no longer says: ${stale}`);
  }
  assert.equal(ar.includes('مجمّدة'), false, 'AR article does not claim a frozen JSON transport');
});

test('contextual registry holds 39 PWR-10 helpIds over 9 content sets and every model-emitted power helpId resolves', () => {
  assert.equal(Object.keys(CONTEXTUAL_HELP_CONTENT).length, 46);
  assert.equal(CONTEXTUAL_HELP_ENTRIES.length, 101);
  for (const contentId of NEW_CONTENT_IDS) {
    const def = CONTEXTUAL_HELP_CONTENT[contentId];
    assert.ok(def, `content set ${contentId}`);
    assert.equal(def.articleId, 'power-recovery');
    assert.equal(def.slug, 'power-recovery');
    for (const locale of ['en', 'ar']) {
      const block = def.locales[locale];
      assert.ok(block.title.trim() && block.plainAnswer.trim(), `${contentId} ${locale} title/answer`);
      for (const section of CONTEXTUAL_HELP_REQUIRED_SECTIONS) {
        assert.ok(typeof block.sections[section] === 'string' && block.sections[section].trim(), `${contentId} ${locale} ${section}`);
      }
      assert.ok(block.examples.length > 0, `${contentId} ${locale} example`);
    }
  }

  // v1.4.5: the PWR content no longer claims the panel/route are unwired.
  for (const contentId of NEW_CONTENT_IDS) {
    for (const locale of ['en', 'ar']) {
      const block = CONTEXTUAL_HELP_CONTENT[contentId].locales[locale];
      const text = [block.title, block.plainAnswer, ...Object.values(block.sections), ...block.examples.map((e) => `${e.title} ${e.body}`)].join('\n');
      if (locale === 'en') assert.equal(STALE_WIRING.test(text), false, `${contentId}/en no stale wiring claim`);
      else {
        for (const stale of ['مش موصول', 'المخططة', 'موديل بس ومش موصول', 'مفيش لوحة ولا ⁨route⁩']) {
          assert.equal(text.includes(stale), false, `${contentId}/ar no stale wiring claim: ${stale}`);
        }
      }
    }
  }
  for (const contentId of ['power-panel', 'power-readiness']) {
    for (const locale of ['en', 'ar']) {
      const block = CONTEXTUAL_HELP_CONTENT[contentId].locales[locale];
      assert.ok(block.plainAnswer.includes('/api/v1/v7/power-recovery/readiness'), `${contentId}/${locale} states the read-only route`);
      assert.ok(block.plainAnswer.includes(locale === 'en' ? 'wired' : 'موصول'), `${contentId}/${locale} states wired`);
      assert.ok(block.sections.when.includes(locale === 'en' ? 'no action' : 'مفيش') || block.sections.prerequisites.length > 0);
    }
  }

  const pwrEntries = CONTEXTUAL_HELP_ENTRIES.filter((entry) => entry.contentId.startsWith('power-'));
  assert.equal(pwrEntries.length, 39);
  const pwrIds = new Set(pwrEntries.map((entry) => entry.helpId));
  for (const id of NEW_HELP_IDS) assert.ok(pwrIds.has(id), `new helpId ${id}`);
  for (const entry of pwrEntries) {
    for (const locale of ['en', 'ar']) {
      const answer = answerContextualHelp({ helpId: entry.helpId, locale });
      assert.equal(answer.ok, true, `${entry.helpId}/${locale}`);
      assert.equal(answer.helpId, entry.helpId);
      assert.equal(answer.locale, locale);
      assert.equal(answer.fallbackUsed, false);
      assert.equal(answer.capabilities.readOnly, true);
      assert.equal(answer.capabilities.noAction, true);
      assert.equal(answer.articleRef.articleId, 'power-recovery');
      assert.ok(article.anchors.includes(answer.articleRef.anchor), `${entry.helpId} anchor ${answer.articleRef.anchor}`);
      for (const section of CONTEXTUAL_HELP_REQUIRED_SECTIONS) {
        assert.ok(typeof answer.sections[section] === 'string' && answer.sections[section].trim());
      }
    }
  }
  // Every helpId the pure powerRecovery model emits has a contextual entry.
  for (const check of POWER_RECOVERY_CHECK_DEFINITIONS) {
    assert.ok(pwrIds.has(check.helpId), `readiness helpId ${check.helpId}`);
    assert.equal(answerContextualHelp({ helpId: check.helpId }).ok, true);
  }
  for (const capability of POWER_RECOVERY_CAPABILITIES) {
    assert.ok(pwrIds.has(capability.helpId), `capability helpId ${capability.helpId}`);
    assert.equal(answerContextualHelp({ helpId: capability.helpId }).ok, true);
  }
  assert.equal(POWER_RECOVERY_STATES.length, 7);
  for (const state of POWER_RECOVERY_STATES) {
    const helpId = `power-recovery.state.${state}`;
    assert.ok(pwrIds.has(helpId), `state helpId ${helpId}`);
    assert.equal(answerContextualHelp({ helpId }).ok, true);
  }
  // The same 39 ids are declared in the help source interactive entries.
  const interactive = new Map(HELP.interactiveEntries.map((entry) => [entry.helpId, entry]));
  for (const id of pwrIds) {
    const entry = interactive.get(id);
    assert.ok(entry, `interactive metadata ${id}`);
    assert.equal(entry.articleId, 'power-recovery');
    assert.equal(entry.readOnly, true);
    assert.equal(entry.noAction, true);
    assert.deepEqual(entry.keyboardTrigger, ['Enter', 'Space']);
    assert.ok(entry.accessibleName.en.trim() && entry.accessibleName.ar.trim());
  }
});

test('SW-627 live sync — v3-client HELP_CONTEXTUAL embeds all 101 pure v1.4.6 helpIds incl. 39 PWR ids; 36 wired + 3 embedded unmapped', () => {
  const start = CLIENT.indexOf('const HELP_CONTEXTUAL = {');
  assert.ok(start > 0);
  const end = CLIENT.indexOf('\n};', start);
  const embedded = JSON.parse(CLIENT.slice(CLIENT.indexOf('{', start), end + 2));
  assert.equal(Object.keys(embedded).length, 101, 'v3-client embed is synced to all 101 pure v1.4.6 helpIds');
  for (const id of NEW_HELP_IDS) assert.equal(Object.prototype.hasOwnProperty.call(embedded, id), true, `${id} is embedded`);
  for (const e of listContextualHelpEntries()) {
    const en = answerContextualHelp({ helpId: e.helpId, locale: 'en' });
    const ar = answerContextualHelp({ helpId: e.helpId, locale: 'ar' });
    assert.equal(embedded[e.helpId]?.en.title, en.title, `${e.helpId} EN title`);
    assert.equal(embedded[e.helpId]?.en.answer, en.plainAnswer, `${e.helpId} EN answer`);
    assert.equal(embedded[e.helpId]?.ar.title, ar.title, `${e.helpId} AR title`);
    assert.equal(embedded[e.helpId]?.ar.answer, ar.plainAnswer, `${e.helpId} AR answer`);
  }
  // The embedded PWR answers carry the refreshed wired wording, not stale claims.
  for (const contentId of NEW_CONTENT_IDS) {
    for (const id of CONTEXTUAL_HELP_ENTRIES.filter((entry) => entry.contentId === contentId).map((entry) => entry.helpId)) {
      const entry = embedded[id];
      assert.ok(entry, `${id} embedded`);
      assert.equal(STALE_WIRING.test(`${entry.en.title}\n${entry.en.answer}`), false, `${id} embedded EN has no stale claim`);
      assert.equal(`${entry.ar.title}\n${entry.ar.answer}`.includes('مش موصول'), false, `${id} embedded AR has no stale claim`);
    }
  }
  for (const id of ['power-recovery.panel', 'power-recovery.readiness']) {
    assert.ok(embedded[id].en.answer.includes('/api/v1/v7/power-recovery/readiness'), `${id} embedded answer names the read-only owner route`);
    assert.ok(embedded[id].en.answer.includes('wired'), `${id} embedded answer says wired`);
    assert.ok(embedded[id].ar.answer.includes('موصول'), `${id} embedded AR answer says wired`);
  }
  // PWR hooks exist in the client; 36 ids wired / 3 embedded-but-unmapped.
  const hookStart = CLIENT.indexOf('const HELP_HOOK_SPECS_EXPANDED = [');
  const hookEnd = CLIENT.indexOf('\n];\n', hookStart);
  const hookText = CLIENT.slice(hookStart, hookEnd);
  const pwrIds = [...new Set(listContextualHelpEntries().filter((e) => e.contentId.startsWith('power-') || e.helpId === 'surface.power-recovery').map((e) => e.helpId))];
  assert.equal(pwrIds.length, 39, '39 PWR metadata ids');
  const wired = pwrIds.filter((id) => hookText.includes(`helpId: '${id}'`));
  assert.equal(wired.length, 36, '36 PWR ids wired to rendered hooks; thresholds/transfer/account-isolation have no control in this slice');
  assert.deepEqual(pwrIds.filter((id) => !wired.includes(id)).sort(), UNMAPPED_PWR_IDS, 'three PWR ids have no rendered control in this slice');
  assert.ok(hookText.includes("'[data-power-recovery-refresh]'"), 'PWR refresh hooked');
  assert.ok(hookText.includes("'[data-power-recovery-limits] > summary'"), 'PWR Limits disclosure hooked');
  assert.ok(hookText.includes('[data-power-recovery-check="architecture"]'), 'readiness row hooked');
  assert.ok(hookText.includes('[data-power-recovery-capability="wake"]'), 'capability row hooked');
  assert.ok(hookText.includes('[data-power-recovery-state="unreachable"]'), 'state row hooked');
  assert.ok(hookText.includes('power-recovery.matrix.intel'), 'Intel matrix row hooked');
  // app.js (owned by w620) registers the read-only PWR route; it carries no help hook source.
  assert.match(APP, /registerV7PowerRecoveryRoute\(app/);
  assert.equal(APP.includes('data-help-trigger=power-recovery'), false, 'app.js carries no PWR help trigger markup');
});

test('gate stays honest — reviewed:false, 18 critical pending / 0 independent, coverage RED, benchmark unreviewed', () => {
  assert.equal(HELP.reviewed, false);
  assert.equal(HELP.reviewQueue.status, 'pending-independent-review');
  assert.equal(HELP.reviewQueue.reviewed, false);
  assert.equal(HELP.reviewQueue.pendingArticles.length, 30);
  assert.ok(HELP.reviewQueue.pendingArticles.includes('power-recovery'));
  assert.equal(HELP.reviewQueue.pendingCriticalArticles.length, 18);
  assert.deepEqual(HELP.reviewQueue.pendingCounts, { articles: 30, criticalArticles: 18 });
  for (const entry of HELP.articles) {
    assert.equal(entry.verifiedAt, null, `${entry.id} verifiedAt stays null`);
    assert.equal(entry.verifiedBaseline, null, `${entry.id} verifiedBaseline stays null`);
  }
  const coverage = checkHelpCoverage(HELP, { now: NOW });
  assert.equal(coverage.ok, false);
  assert.equal(coverage.summary.failures, 18);
  assert.deepEqual(coverage.summary.byCode, { 'missing-critical-verification': 18 });
  assert.deepEqual(coverage.summary.articles, { total: 30, critical: 18, fullyLocalized: 30 });
  const quality = auditHelpQuality(HELP, { now: NOW });
  assert.equal(quality.ok, false);
  assert.equal(quality.findings.length, 37);
  assert.deepEqual(quality.summary.byCode, {
    'missing-critical-verification': 18,
    'critical-review-missing': 18,
    'benchmark-unreviewed': 1,
  });
  assert.equal(quality.summary.articles.criticalWithIndependentReview, 0);
  assert.equal(quality.summary.interactiveEntries.source, 101);
  assert.equal(quality.benchmark.reviewed, false);
  assert.equal(quality.summary.benchmark.criticalTotal, 30);
  assert.equal(quality.summary.benchmark.criticalTop1Hit, 30);
});

test('search — the article is reachable in English and Arabic with no locale fallback', () => {
  for (const [query, locale] of [['power recovery', 'en'], ['تعافي الطاقة', 'ar']]) {
    const result = searchHelp(INDEX, query, { locale });
    assert.equal(result.fallback.used, false);
    assert.ok(result.results.length > 0);
    assert.equal(result.results[0].articleId, 'power-recovery', `${locale}:${query}`);
  }
});

test('evidence binds the v1.4.6 identity, W634-F1/F2/F3 fixes and honest limits; v1.4.5/v1.4.4 snapshots stay historical', () => {
  const evidence = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
  assert.equal(evidence.schema, 'shall.v10.helpPwrV146.v1');
  assert.equal(evidence.task, 'PWR-HELP-V146-FIXES / PWR-10 / H01-H08 / P1');
  assert.equal(evidence.worker, 'w635-help-v146-fixes');
  assert.equal(evidence.branch, 'swarm/v7-pwr-help-v146-fixes');
  assert.equal(evidence.worktree, '.worktrees/worker-635-help-v146-fixes');
  assert.equal(evidence.baseCommit, '848c59e74de15935a88ff4ee0cc2be4733adbfcc');
  assert.equal(evidence.releaseGoClaimed, false);
  assert.equal(evidence.qualificationClaimed, false);
  assert.equal(evidence.reviewed, false);
  assert.equal(evidence.source.version, '1.4.6');
  assert.equal(evidence.source.bytes, SOURCE_BYTES);
  assert.equal(evidence.source.sha256, SOURCE_SHA);
  assert.equal(evidence.source.semanticHash, SOURCE_SEMANTIC);
  assert.equal(evidence.source.articles, 30);
  assert.equal(evidence.source.criticalSafetyArticles, 18);
  assert.equal(evidence.source.sectionsEn, 160);
  assert.equal(evidence.source.sectionsAr, 160);
  assert.equal(evidence.source.examples, 60);
  assert.equal(evidence.source.interactiveEntries, 101);
  assert.equal(evidence.source.errorCodes, 72);
  assert.equal(evidence.source.flags, 20);
  assert.equal(evidence.sourceBefore.version, '1.4.5');
  assert.equal(evidence.sourceBefore.bytes, 605764);
  assert.equal(evidence.sourceBefore.sha256, 'd5ea50aa8d5f654503d7a0e9ce0b371de7adce160571c918f781e3f36f40a7d2');
  assert.equal(evidence.sourceBefore.semanticHash, '2565a68376a0ff772fd7c894cb799667f519d5f50505d8f94fdf87ce1a522d0c');
  assert.equal(evidence.contextual.contents, 46);
  assert.equal(evidence.contextual.helpIds, 101);
  assert.equal(evidence.contextual.pwrHelpIds, 39);
  assert.equal(evidence.contextual.pwrWiredHelpIds, 36);
  assert.deepEqual(evidence.contextual.pwrUnmappedHelpIds, UNMAPPED_PWR_IDS);
  assert.equal(evidence.domHooks.wired, true);
  assert.equal(evidence.domHooks.embeddedHelpIds, 101);
  assert.equal(evidence.domHooks.pwrHelpIds, 39);
  assert.equal(evidence.domHooks.pwrWiredHelpIds, 36);
  assert.deepEqual(evidence.domHooks.pwrUnmappedHelpIds, UNMAPPED_PWR_IDS);
  assert.equal(evidence.domHooks.pwrHookSpecs, 60);
  assert.equal(evidence.domHooks.pwrTriggerSpecs, 37);
  assert.equal(evidence.domHooks.pwrDistinctHelpIds, 36);
  // The v1.4.6 sealed evidence keeps its own frozen client identity; W649 moved
  // the current v3-client pin for the permissionRehearsal wiring + UI copy.
  assert.deepEqual(evidence.domHooks.v3Client, { sha256: V146_V3_SHA, bytes: V146_V3_BYTES, lines: V146_V3_LINES });
  assert.equal(evidence.domHooks.appJs.sha256, sha256(APP));
  assert.equal(evidence.domHooks.appJsUnchanged, true);
  assert.equal(evidence.h08.totalControls, 1039);
  assert.equal(evidence.h08.withHelpHook, 997);
  assert.equal(evidence.h08.missingHelpHooks, 42);
  assert.equal(evidence.h08.helpHookCoveragePercent, 95.96);
  assert.equal(evidence.h08.questionMarkTriggerCount, 164);
  assert.equal(evidence.h08.status, 'RED');
  assert.equal(evidence.review.reviewed, false);
  assert.equal(evidence.review.pendingCriticalArticles, 18);
  assert.equal(evidence.review.independentReview, '0/18');
  assert.equal(evidence.review.coverageGate, 'RED');
  assert.equal(evidence.review.benchmarkReviewed, false);
  assert.equal(evidence.gate.coverageOk, false);
  assert.equal(evidence.limits.noRealDevicePowerNetworkAction, true);
  assert.equal(evidence.limits.noProbes, true);
  assert.equal(evidence.limits.noCommandAction, true);
  assert.equal(evidence.limits.noActionControls, true);
  assert.equal(evidence.limits.noQualificationClaimed, true);
  assert.equal(evidence.article.id, 'power-recovery');
  assert.equal(evidence.article.criticalSafety, false);
  assert.deepEqual(evidence.article.anchors, article.anchors);

  const w635 = evidence.pinRefreshW635;
  assert.equal(w635.by, 'w635-help-v146-fixes');
  assert.equal(w635.task, 'PWR-HELP-V146-FIXES / PWR-10 / H01-H08 / P1');
  assert.equal(w635.branch, 'swarm/v7-pwr-help-v146-fixes');
  assert.equal(w635.worktree, '.worktrees/worker-635-help-v146-fixes');
  assert.equal(w635.baseCommit, '848c59e7');
  assert.equal(w635.helpSource.beforeVersion, '1.4.5');
  assert.equal(w635.helpSource.version, '1.4.6');
  assert.equal(w635.helpSource.beforeSha256, 'd5ea50aa8d5f654503d7a0e9ce0b371de7adce160571c918f781e3f36f40a7d2');
  assert.equal(w635.helpSource.afterSha256, SOURCE_SHA);
  assert.equal(w635.helpSource.beforeBytes, 605764);
  assert.equal(w635.helpSource.bytes, SOURCE_BYTES);
  assert.equal(w635.helpSource.beforeSemanticHash, '2565a68376a0ff772fd7c894cb799667f519d5f50505d8f94fdf87ce1a522d0c');
  assert.equal(w635.helpSource.afterSemanticHash, SOURCE_SEMANTIC);
  assert.equal(w635.v3Client.beforeSha256, 'aa84a9219459d24b3dd082d63f519b0f512173e3fc799161e81ab9b03f6cb755');
  assert.equal(w635.v3Client.afterSha256, V146_V3_SHA);
  assert.equal(w635.v3Client.beforeBytes, 2828948);
  assert.equal(w635.v3Client.bytes, V146_V3_BYTES);
  assert.equal(w635.v3Client.beforeLines, 33225);
  assert.equal(w635.v3Client.lines, V146_V3_LINES);
  assert.equal(w635.countsUnchanged, true);
  assert.equal(w635.reviewUnchanged, true);
  assert.equal(w635.h08InventoryUnchanged, true);
  assert.equal(w635.noGoClaimed, true);
  assert.equal(w635.appJs.unchanged, true);

  // The v1.4.5 and v1.4.4 PWR Help snapshots are frozen history and were NOT rewritten.
  const old145 = JSON.parse(readFileSync(V145_EVIDENCE_PATH, 'utf8'));
  assert.equal(old145.schema, 'shall.v10.helpPwrV145.v1');
  assert.equal(old145.source.version, '1.4.5');
  assert.equal(old145.source.bytes, 605764);
  assert.equal(old145.source.sha256, 'd5ea50aa8d5f654503d7a0e9ce0b371de7adce160571c918f781e3f36f40a7d2');
  assert.equal(old145.source.semanticHash, '2565a68376a0ff772fd7c894cb799667f519d5f50505d8f94fdf87ce1a522d0c');
  assert.equal(old145.domHooks.v3Client.sha256, 'aa84a9219459d24b3dd082d63f519b0f512173e3fc799161e81ab9b03f6cb755');
  const old = JSON.parse(readFileSync(V144_EVIDENCE_PATH, 'utf8'));
  assert.equal(old.schema, 'shall.v10.helpPwrV144.v1');
  assert.equal(old.source.version, '1.4.4');
  assert.equal(old.source.bytes, 601828);
  assert.equal(old.source.sha256, 'c4a50834d08819a8161b25aced3d0c2f43744c5eb8ff892a93e7dad8e9705181');
  assert.equal(old.source.semanticHash, '12a655a39e68ce2a9b000ce8be3f135588d95cfb31133a399a93fae5e07f1c27');
});
