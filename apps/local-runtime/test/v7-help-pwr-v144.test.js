// SW-621 / PWR-10 / H01-H08 / P1 — Device Power & Recovery bilingual Help v1.4.4.
//
// Keychain-free static validation only: no server, browser, network, device,
// power, battery, relay or credentials action is performed. The assertions
// bind the v1.4.4 source identity, the EN+AR power-recovery article claims,
// the 39 metadata-only contextual helpIds over 9 content sets, the unchanged
// 18-critical / reviewed:false / RED gate, and the absence of DOM hooks
// (app.js and v3-client.js are untouched; w620 moves v3-client next).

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
const EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v7-help-pwr-v144-2026-12-23.json');
const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const APP_PATH = join(REPO_ROOT, 'apps/local-runtime/src/app.js');
const NOW = '2026-12-23T00:00:00Z';

const SOURCE_SHA = 'c4a50834d08819a8161b25aced3d0c2f43744c5eb8ff892a93e7dad8e9705181';
const SOURCE_SEMANTIC = '12a655a39e68ce2a9b000ce8be3f135588d95cfb31133a399a93fae5e07f1c27';
const SOURCE_BYTES = 601828;

const HELP_RAW = readFileSync(HELP_PATH, 'utf8');
const HELP = JSON.parse(HELP_RAW);
const INDEX = buildHelpIndex(HELP);
const CLIENT = readFileSync(CLIENT_PATH, 'utf8');
const APP = readFileSync(APP_PATH, 'utf8');
const article = HELP.articles.find((entry) => entry.id === 'power-recovery');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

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

test('v1.4.4 source identity — 601828 bytes / c4a50834…, semantic 12a655a3…; 30 articles / 18 critical / 160+160 sections / 60 examples / 101 entries', () => {
  assert.equal(HELP.schema, 'shall.help.source.v1');
  assert.equal(HELP.version, '1.4.4');
  assert.equal(HELP.updatedAt, '2026-12-23');
  assert.equal(HELP.reviewed, false);
  assert.equal(HELP.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(Buffer.byteLength(HELP_RAW), SOURCE_BYTES);
  assert.equal(sha256(HELP_RAW), SOURCE_SHA);
  assert.equal(helpSourceHash(HELP), SOURCE_SEMANTIC);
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

test('power-recovery article exists in EN+AR with the readiness, state, relay, gate, threshold, transfer, isolation, Intel-matrix and limits anchors', () => {
  assert.ok(article, 'power-recovery article exists');
  assert.equal(article.slug, 'power-recovery');
  assert.equal(article.criticalSafety, false, 'the new article does not change the 18 critical articles');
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
    'never duplicates', 'public ports', 'trusted', '70 rows', 'synthetic', 'not wired', 'No real device',
  ]) assert.ok(en.includes(term), `EN article states: ${term}`);
  const ar = [article.locales.ar.title, ...article.locales.ar.headings, ...article.locales.ar.body.map((s) => s.text)]
    .join('\n').replace(/[\u2066\u2067\u2068\u2069]/g, '');
  for (const term of [
    'تعافي الطاقة', 'عزل الحساب', 'إقران', 'أحادي الاستخدام', 'دون اتصال', 'MacBookPro16,1', 'x86_64',
    'دليل عتاد', 'untested', 'unreachable', 'wake_requested', 'login_or_filevault_required',
    'confirmed_off', 'authenticated:true, ok:true', 'cold boot', 'منافذ عامة', '70 صف', 'اصطناعي',
    'مش موصول', 'step-up', 'drain', 'opt-in صريح', 'checkpoint',
  ]) assert.ok(ar.includes(term), `AR article states: ${term}`);
});

test('contextual registry adds 39 metadata-only PWR-10 helpIds over 9 content sets and every model-emitted power helpId resolves', () => {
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
  // The same 39 metadata-only ids are declared in the help source interactive entries.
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

test('SW-627 live sync — v3-client HELP_CONTEXTUAL embeds all 101 pure v1.4.4 helpIds incl. 39 PWR ids and the PWR DOM hooks/triggers are wired', () => {
  const start = CLIENT.indexOf('const HELP_CONTEXTUAL = {');
  assert.ok(start > 0);
  const end = CLIENT.indexOf('\n};', start);
  const embedded = JSON.parse(CLIENT.slice(CLIENT.indexOf('{', start), end + 2));
  assert.equal(Object.keys(embedded).length, 101, 'v3-client embed is synced to all 101 pure v1.4.4 helpIds');
  for (const id of NEW_HELP_IDS) assert.equal(Object.prototype.hasOwnProperty.call(embedded, id), true, `${id} is embedded`);
  for (const e of listContextualHelpEntries()) {
    const en = answerContextualHelp({ helpId: e.helpId, locale: 'en' });
    const ar = answerContextualHelp({ helpId: e.helpId, locale: 'ar' });
    assert.equal(embedded[e.helpId]?.en.title, en.title, `${e.helpId} EN title`);
    assert.equal(embedded[e.helpId]?.en.answer, en.plainAnswer, `${e.helpId} EN answer`);
    assert.equal(embedded[e.helpId]?.ar.title, ar.title, `${e.helpId} AR title`);
    assert.equal(embedded[e.helpId]?.ar.answer, ar.plainAnswer, `${e.helpId} AR answer`);
  }
  // PWR hooks exist in the client; the metadata-only claim is false after w620/SW-627.
  const hookStart = CLIENT.indexOf('const HELP_HOOK_SPECS_EXPANDED = [');
  const hookEnd = CLIENT.indexOf('\n];\n', hookStart);
  const hookText = CLIENT.slice(hookStart, hookEnd);
  const pwrIds = [...new Set(listContextualHelpEntries().filter((e) => e.contentId.startsWith('power-') || e.helpId === 'surface.power-recovery').map((e) => e.helpId))];
  assert.equal(pwrIds.length, 39, '39 PWR metadata ids');
  const wired = pwrIds.filter((id) => hookText.includes(`helpId: '${id}'`));
  assert.equal(wired.length, 36, '36 PWR ids wired to rendered hooks; thresholds/transfer/account-isolation have no control in this slice');
  assert.deepEqual(pwrIds.filter((id) => !wired.includes(id)).sort(), ['power-recovery.account-isolation', 'power-recovery.thresholds', 'power-recovery.transfer'], 'three PWR ids have no rendered control in this slice');
  assert.ok(hookText.includes("'[data-power-recovery-refresh]'"), 'PWR refresh hooked');
  assert.ok(hookText.includes("'[data-power-recovery-limits] > summary'"), 'PWR Limits disclosure hooked');
  assert.ok(hookText.includes('[data-power-recovery-check="architecture"]'), 'readiness row hooked');
  assert.ok(hookText.includes('[data-power-recovery-capability="wake"]'), 'capability row hooked');
  assert.ok(hookText.includes('[data-power-recovery-state="unreachable"]'), 'state row hooked');
  assert.ok(hookText.includes('power-recovery.matrix.intel'), 'Intel matrix row hooked');
  // app.js (owned by w620) now registers the read-only PWR route; it carries no help hook source.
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

test('search — the new article is reachable in English and Arabic with no locale fallback', () => {
  for (const [query, locale] of [['power recovery', 'en'], ['تعافي الطاقة', 'ar']]) {
    const result = searchHelp(INDEX, query, { locale });
    assert.equal(result.fallback.used, false);
    assert.ok(result.results.length > 0);
    assert.equal(result.results[0].articleId, 'power-recovery', `${locale}:${query}`);
  }
});

test('evidence binds the v1.4.4 identity, counts, contextual metadata and limits', () => {
  const evidence = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
  assert.equal(evidence.schema, 'shall.v10.helpPwrV144.v1');
  assert.equal(evidence.task, 'SW-621 / PWR-10 / H01-H08 / P1');
  assert.equal(evidence.worker, 'w621-pwr-help');
  assert.equal(evidence.releaseGoClaimed, false);
  assert.equal(evidence.reviewed, false);
  assert.equal(evidence.source.version, '1.4.4');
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
  assert.equal(evidence.contextual.contents, 46);
  assert.equal(evidence.contextual.helpIds, 101);
  assert.equal(evidence.contextual.newContents, 9);
  assert.equal(evidence.contextual.newHelpIds.length, 39);
  assert.equal(new Set(evidence.contextual.newHelpIds).size, 39);
  assert.equal(evidence.contextual.localizedBlocks, 92);
  assert.equal(evidence.domHooks.wired, false);
  assert.equal(evidence.domHooks.v3ClientEdited, false);
  assert.equal(evidence.domHooks.embeddedHelpIds, 62);
  assert.equal(evidence.domHooks.appJsEdited, false);
  assert.equal(evidence.domHooks.v3ClientSha256, '42308fa9f8b646b7a68d9836e4db751e5db6c879e9e0a59fa8dd709e2f2b2718', 'w621 snapshot hash stays historical');
  assert.equal(evidence.domHooks.appJsSha256, '4aa56885b82d037a95a74b84209a944c89b5ec6cee5e81a9c6929dd230142d52', 'w621 snapshot hash stays historical');
  assert.equal(evidence.review.reviewed, false);
  assert.equal(evidence.review.pendingCriticalArticles, 18);
  assert.equal(evidence.review.independentReview, '0/18');
  assert.equal(evidence.review.coverageGate, 'RED');
  assert.equal(evidence.review.benchmarkReviewed, false);
  assert.equal(evidence.article.id, 'power-recovery');
  assert.equal(evidence.article.criticalSafety, false);
  assert.deepEqual(evidence.article.anchors, article.anchors);
  assert.equal(evidence.limits.syntheticPureModelOnly, true);
  assert.equal(evidence.limits.noRealDevicePowerNetworkAction, true);
  assert.equal(evidence.limits.noDomHooks, true);
  // SW-627 refreshed the current pins without rewriting the w621 historical snapshot.
  const w627 = evidence.pinRefreshW627;
  assert.equal(w627.by, 'w627-pwr-live-help-pins');
  assert.equal(w627.task, 'SW-627 / PWR-10 / H08 / H04 / current-validation');
  assert.equal(w627.baseCommit, '5f847405');
  assert.equal(w627.domHooksWired, true);
  assert.equal(w627.embeddedHelpIds, 101);
  assert.equal(w627.pwrHelpIds, 39);
  assert.equal(w627.pwrHookSpecs, 60);
  assert.equal(w627.pwrTriggerSpecs, 37);
  assert.equal(w627.pwrDistinctHelpIds, 36);
  assert.equal(w627.v3Client.sha256, sha256(readFileSync(CLIENT_PATH)));
  assert.equal(w627.appJs.sha256, sha256(readFileSync(APP_PATH)));
  assert.equal(w627.helpSource.sha256, SOURCE_SHA);
  assert.equal(w627.helpSource.version, '1.4.4');
  assert.equal(w627.helpSource.semanticHash, SOURCE_SEMANTIC);
  assert.equal(w627.helpSource.bytes, SOURCE_BYTES);
  assert.equal(w627.helpContentEdited, false);
  assert.equal(w627.reviewed, false);
  assert.equal(w627.criticalSafetyArticles, 18);
  assert.equal(w627.independentReview, '0/18');
  assert.equal(w627.coverageGate, 'RED');
});
