// V7.1 SW-611 / H01-H08 / P1 — Help source v1.4.3 fixes for the SW-607 audit
// findings F01-F07. Keychain-free static validation only (no browser/server).
//
// Audit evidence from SW-607 stays the historical v1.4.2 snapshot; this test
// validates the v1.4.3 source/contextual-registry remediation and the fact that
// the review state is still unreviewed / 18 critical pending / 0 independent /
// coverage RED.
//
//   node --test apps/local-runtime/test/v7-help-audit-findings-v143.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkHelpCoverage, buildHelpIndex, searchHelp } from '../../../packages/shall-product/src/helpCenter.js';
import { auditHelpQuality } from '../../../packages/shall-product/src/helpQuality.js';
import { answerContextualHelp, CONTEXTUAL_HELP_ENTRIES, CONTEXTUAL_HELP_CONTENT, listContextualHelpEntries } from '../../../packages/shall-product/src/contextualHelp.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const HELP_PATH = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v7-help-audit-findings-v143-2026-12-23.json');
const HELP_BYTES = readFileSync(HELP_PATH);
const HELP_TEXT = HELP_BYTES.toString('utf8');
const HELP = JSON.parse(HELP_TEXT);
const CLIENT = readFileSync(CLIENT_PATH, 'utf8');
const EVIDENCE = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
const NOW = '2026-12-23T00:00:00Z';
const SHA = createHash('sha256').update(HELP_BYTES).digest('hex');

const article = (id) => HELP.articles.find((entry) => entry.id === id);
const enText = (id) => {
  const a = article(id);
  assert.ok(a, `article ${id} exists`);
  return a.locales.en.body.map((section) => section.text).join('\n');
};

test('v1.4.5 source identity — 30 articles / 18 critical / 160+160 sections / 60 examples / 101 interactive / 72 errorCodes', () => {
  assert.equal(HELP.schema, 'shall.help.source.v1');
  assert.equal(HELP.version, '1.4.5');
  assert.equal(HELP.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(HELP.reviewed, false);
  assert.equal(HELP.articles.length, 30);
  assert.equal(HELP.articles.filter((a) => a.criticalSafety === true).length, 18);
  assert.equal(HELP.articles.reduce((n, a) => n + a.locales.en.body.length, 0), 160);
  assert.equal(HELP.articles.reduce((n, a) => n + a.locales.ar.body.length, 0), 160);
  assert.equal(HELP.articles.reduce((n, a) => n + (a.examples?.length ?? 0), 0), 60);
  assert.equal(HELP.interactiveEntries.length, 101);
  assert.equal(HELP.errorCodes.length, 72);
  assert.equal(HELP.flags.length, 20);
  assert.equal(HELP.benchmark.queries.length, 262);
  for (const a of HELP.articles) assert.equal(a.locales.en.body.length, a.locales.ar.body.length, `${a.id} EN=AR sections`);
  assert.equal(article('account-security').criticalSafety, false, 'account-security does not change the 18 critical articles');
});

test('gate stays honest: reviewed:false, 18 critical pending, 0/18 independent, coverage RED, benchmark unreviewed', () => {
  assert.equal(HELP.reviewed, false);
  assert.equal(HELP.reviewQueue.status, 'pending-independent-review');
  assert.equal(HELP.reviewQueue.reviewed, false);
  assert.equal(HELP.reviewQueue.pendingCriticalArticles.length, 18);
  assert.equal(HELP.reviewQueue.pendingArticles.length, 30);
  assert.deepEqual(HELP.reviewQueue.pendingCounts, { articles: 30, criticalArticles: 18 });
  assert.equal(HELP.benchmark.reviewed, false);
  assert.equal(HELP.benchmark.reviewedBy, null);
  assert.equal(HELP.benchmark.reviewedAt, null);
  for (const a of HELP.articles) { assert.equal(a.verifiedAt, null, `${a.id} verifiedAt`); assert.equal(a.verifiedBaseline, null, `${a.id} verifiedBaseline`); }
  const coverage = checkHelpCoverage(HELP, { now: NOW });
  assert.equal(coverage.ok, false, 'release coverage gate stays RED');
  assert.equal(coverage.summary.failures, 18);
  assert.deepEqual(coverage.summary.byCode, { 'missing-critical-verification': 18 });
  assert.deepEqual(coverage.summary.articles, { total: 30, critical: 18, fullyLocalized: 30 });
  assert.equal(coverage.summary.screens.total, 27);
  assert.equal(coverage.summary.actions.total, 80);
  const quality = auditHelpQuality(HELP, { now: NOW });
  assert.equal(quality.ok, false);
  assert.equal(quality.findings.length, 37);
  assert.deepEqual(quality.summary.byCode, { 'missing-critical-verification': 18, 'critical-review-missing': 18, 'benchmark-unreviewed': 1 });
  assert.equal(quality.summary.articles.criticalWithIndependentReview, 0);
  assert.equal(searchHelp(buildHelpIndex(HELP), 'account security', { locale: 'en' }).results[0].articleId, 'account-security');
});

test('W607 F01-F07 fixes are in the source: live rich wiring, steer/claimed + codes, V7 pairing, isolated restore, Account security, labels, no w232', () => {
  // F01 — rich response host wiring is live; no pending/inert claim in article/example/pure contextual answer.
  assert.match(enText('rich-responses'), /host wiring is live in this build/i);
  assert.equal(/toolbar buttons .*inert|not loaded by the app yet|host .* has to load rich\.css/i.test(enText('rich-responses')), false);
  assert.equal(/still pending/i.test(answerContextualHelp({ helpId: 'rich.response', locale: 'en' }).plainAnswer), false);
  assert.match(answerContextualHelp({ helpId: 'rich.response', locale: 'en' }).plainAnswer, /host wiring is live/i);
  for (const id of ['rich.response.tables', 'rich.response.copy', 'rich.response.columns', 'rich.response.bidi']) {
    assert.match(answerContextualHelp({ helpId: id, locale: 'en' }).plainAnswer, /host wiring is live/i, id);
  }
  // F02 — steer/claimed + shipped steer/* lookup rows.
  assert.equal(HELP_TEXT.includes('claimed-conflict'), false);
  assert.ok(HELP_TEXT.includes('(409 steer/claimed)'));
  for (const code of ['steer/claimed', 'steer/revision-conflict', 'steer/cancelled', 'steer/invalid-state', 'steer/deleted', 'steer/owner-only', 'steer/invalid-input', 'steer/not-found', 'steer/command-conflict']) {
    assert.ok(HELP.errorCodes.some((e) => e.code === code), code);
  }
  assert.ok(article('steer-and-delivery-lifecycle').errorCodes.includes('steer/claimed'));
  // F03 — V7 pairing TTL / lockout / rate limits / UI and no stale "rate limiter yet".
  const remote = enText('remote-device-loss');
  assert.ok(article('remote-device-loss').anchors.includes('pairing-challenges'));
  for (const needle of ['Create pairing challenge', 'Bridged desktop claim', 'Paired devices & credentials', '5 minutes', 'Five failed manual-code attempts', '20 per 10 minutes', '60 per minute per device', '10 per minute per device']) assert.ok(remote.includes(needle), needle);
  assert.equal(HELP_TEXT.includes('rate limiter yet'), false);
  // F04 — isolated restore readiness/preview/apply + hardening.
  assert.ok(article('backup-restore').anchors.includes('isolated-restore'));
  for (const needle of ['Check isolated restore readiness', 'Preview isolated restore', 'Apply isolated restore', 'single-use previewDigest', 'no runtime, scheduler or server starts', 'neutralised inside the restored database']) assert.ok(enText('backup-restore').includes(needle), needle);
  // F05 — Account security EN+AR article + 7 metadata-only contextual helpIds.
  const acct = article('account-security');
  assert.ok(acct);
  assert.equal(acct.locales.en.body.length, 7);
  assert.equal(acct.locales.ar.body.length, 7);
  for (const needle of ['Grant consent', 'Withdraw consent', 'Revoke account', 'Delete account', 'recent sign-in', 'Re-authenticate with Google', 'security tombstone, not a data purge', 'Sign-in is disabled for this account']) assert.ok(enText('account-security').includes(needle), needle);
  const ids = ['settings.account-security', 'settings.account-security.grant-consent', 'settings.account-security.withdraw-consent', 'settings.account-security.revoke', 'settings.account-security.delete', 'settings.account-security.recent-auth', 'settings.account-security.terminal'];
  for (const id of ids) {
    assert.ok(HELP.interactiveEntries.some((e) => e.helpId === id), id);
    assert.ok(CONTEXTUAL_HELP_ENTRIES.some((e) => e.helpId === id), id);
    for (const locale of ['en', 'ar']) {
      const a = answerContextualHelp({ helpId: id, locale });
      assert.equal(a.ok, true, `${id}/${locale}`);
      assert.equal(a.articleRef.articleId, 'account-security');
    }
  }
  assert.equal(CONTEXTUAL_HELP_CONTENT['account-security'] !== undefined, true);
  // F06 — exact shipped labels.
  assert.ok(enText('workspace-tree').includes('Running Now, Needs My Attention'));
  assert.ok(enText('workspace-tree').includes('Action needed'));
  assert.equal(enText('workspace-tree').includes('Action Needed'), false);
  // F07 — no internal w232 token.
  assert.equal(HELP_TEXT.includes('w232'), false);
});

test('SW-627 resolved the recorded embedded-contextual gap — v3-client HELP_CONTEXTUAL mirrors pure v1.4.5 (101 ids) including rich.response* live wording, the 7 account-security ids and the 39 PWR-10 ids', () => {
  const start = CLIENT.indexOf('const HELP_CONTEXTUAL = {');
  assert.ok(start > 0, 'HELP_CONTEXTUAL constant exists');
  const end = CLIENT.indexOf('\n};', start);
  const embedded = JSON.parse(CLIENT.slice(CLIENT.indexOf('{', start), end + 2));
  assert.equal(Object.keys(embedded).length, 101, 'all 101 pure-registry helpIds are embedded');
  for (const entry of listContextualHelpEntries()) {
    const en = answerContextualHelp({ helpId: entry.helpId, locale: 'en' });
    const ar = answerContextualHelp({ helpId: entry.helpId, locale: 'ar' });
    assert.equal(embedded[entry.helpId]?.en.title, en.title, `${entry.helpId} EN title = pure v1.4.5`);
    assert.equal(embedded[entry.helpId]?.en.answer, en.plainAnswer, `${entry.helpId} EN answer = pure v1.4.5`);
    assert.equal(embedded[entry.helpId]?.ar.title, ar.title, `${entry.helpId} AR title = pure v1.4.5`);
    assert.equal(embedded[entry.helpId]?.ar.answer, ar.plainAnswer, `${entry.helpId} AR answer = pure v1.4.5`);
  }
  for (const id of listContextualHelpEntries().filter((e) => e.contentId.startsWith('power-')).map((e) => e.helpId)) {
    assert.equal(embedded[id]?.slug, 'power-recovery', `${id} is embedded against the power-recovery article`);
  }
  for (const id of ['rich.response', 'rich.response.tables', 'rich.response.copy', 'rich.response.columns', 'rich.response.bidi']) {
    const pure = answerContextualHelp({ helpId: id, locale: 'en' });
    assert.equal(embedded[id].en.answer, pure.plainAnswer, `${id} EN answer matches pure v1.4.3 registry`);
    assert.match(embedded[id].en.answer, /host wiring is live/i, `${id} says the host wiring is live`);
    assert.equal(/still pending|inert|not loaded by the app yet/i.test(embedded[id].en.answer), false, `${id} has no stale pending/inert wording`);
  }
  for (const id of ['settings.account-security', 'settings.account-security.grant-consent',
    'settings.account-security.withdraw-consent', 'settings.account-security.revoke',
    'settings.account-security.delete', 'settings.account-security.recent-auth',
    'settings.account-security.terminal']) {
    assert.equal(embedded[id]?.slug, 'account-security', `${id} is embedded against the account-security article`);
    assert.ok(embedded[id].en.title && embedded[id].en.answer && embedded[id].ar.title && embedded[id].ar.answer, `${id} is bilingual`);
  }
  assert.equal(CLIENT.includes('The host UI wiring for the toolbar is still pending.'), false, 'the stale embedded rich-response sentence is gone');
  // The SW-611 evidence block stays the historical record of the earlier gap;
  // SW-614 is the later resolution and does not rewrite that history.
  assert.equal(EVIDENCE.embeddedContextualGap.status, 'remaining-next-slice');
  assert.equal(EVIDENCE.v3Client.repinned, false);
});

test('SW-611 evidence binds the v1.4.3 source identity, counts, fixes, gate and the untouched v3-client pin', () => {
  assert.equal(EVIDENCE.schema, 'shall.evidence.v1');
  assert.equal(EVIDENCE.task, 'SW-611 / H01-H08 / P1');
  assert.equal(EVIDENCE.worker, 'w611-help-v143');
  assert.equal(EVIDENCE.branch, 'swarm/v7-help-audit-findings-v143');
  assert.equal(EVIDENCE.source.version, '1.4.3');
  // The w611 evidence is the frozen v1.4.3 snapshot; it is not rewritten when the live source moves on.
  assert.equal(EVIDENCE.source.sha256, 'aab487ec5be0c074fad8f74c382d7cbe7cbb1c31f5fb7e2bc1cfe09013590ae7');
  assert.equal(EVIDENCE.source.bytes, 544947);
  assert.equal(EVIDENCE.source.articles, 29);
  assert.equal(EVIDENCE.source.criticalSafety, 18);
  assert.equal(EVIDENCE.source.sectionsEn, 150);
  assert.equal(EVIDENCE.source.sectionsAr, 150);
  assert.equal(EVIDENCE.source.examples, 58);
  assert.equal(EVIDENCE.source.interactiveEntries, 62);
  assert.equal(EVIDENCE.source.errorCodes, 72);
  assert.equal(EVIDENCE.source.flags, 20);
  assert.equal(EVIDENCE.source.benchmarkQueries, 262);
  assert.equal(EVIDENCE.review.reviewed, false);
  assert.equal(EVIDENCE.review.pendingCriticalArticles, 18);
  assert.equal(EVIDENCE.review.independentReview, '0/18');
  assert.equal(EVIDENCE.gate.helpGate, 'RED');
  assert.equal(EVIDENCE.gate.structuralBlockers, 0);
  assert.equal(EVIDENCE.gate.coverageFailures, 18);
  assert.equal(EVIDENCE.gate.qualityFindings, 37);
  assert.equal(EVIDENCE.gate.benchmarkTop1Percent, 100);
  assert.equal(EVIDENCE.gate.benchmarkCriticalTop1, '30/30');
  assert.equal(EVIDENCE.gate.benchmarkReviewed, false);
  assert.equal(EVIDENCE.fixes.length, 7);
  for (const id of ['W607-F01', 'W607-F02', 'W607-F03', 'W607-F04', 'W607-F05', 'W607-F06', 'W607-F07']) {
    const f = EVIDENCE.fixes.find((row) => row.id === id);
    assert.ok(f, `evidence records ${id}`);
  }
  assert.equal(EVIDENCE.counts.contextualEntries, 62);
  assert.equal(EVIDENCE.counts.contextualContents, 37);
  assert.equal(EVIDENCE.counts.contextualLocalizedBlocks, 74);
  assert.equal(EVIDENCE.v3Client.pinExpected, '8def27d6ce0132f3a389e6ee5bc3fa578b3e2442e438d78ded14e6578f0167b1');
  assert.equal(EVIDENCE.v3Client.repinned, false);
  assert.equal(EVIDENCE.h08Inventory.repinned, false);
  assert.equal(EVIDENCE.h08Inventory.unchanged, true);
  assert.equal(EVIDENCE.tests.fullNpmTestRun, false);
  assert.equal(EVIDENCE.tests.keychainOrCredentialTestsRun, false);
  assert.equal(EVIDENCE.tests.v3ClientPinFailuresOnly, true);
  assert.equal(EVIDENCE.releaseGoClaimed, false);
});
