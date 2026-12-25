// V7.1 SW-607 — independent Help v1.4.2 content + accessibility audit evidence.
//
// This file is AUDIT EVIDENCE, not an independent-review sign-off. It never
// sets reviewed:true, verifiedAt or verifiedBaseline in the help source.
//
// Default run (keychain-free, static, no browser/server):
//   node --test apps/local-runtime/test/v7-help-independent-review.test.js
// Opt-in live Chromium audit (temp SQLite/dataDir, loopback test IdP, synthetic data):
//   SHALL_W607_HELP_REVIEW_LIVE=1 node --test apps/local-runtime/test/v7-help-independent-review.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerContextualHelp } from '../../../packages/shall-product/src/contextualHelp.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const HELP_PATH = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v7-help-independent-review-2026-12-23.json');
const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const HELPC = (...parts) => join(REPO_ROOT, ...parts);

const helpBytes = readFileSync(HELP_PATH);
const help = JSON.parse(helpBytes.toString('utf8'));
const helpText = helpBytes.toString('utf8');
const client = readFileSync(CLIENT_PATH, 'utf8');
const evidence = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
const fileText = (rel) => readFileSync(HELPC(rel), 'utf8');

test('audit evidence records the historical v1.4.2 snapshot; current source is v1.4.6 after the fixes', () => {
  assert.equal(evidence.schema, 'shall.help.independentReview.audit.v1');
  assert.equal(evidence.taskId, 'SW-607/H01-H08/P1');
  assert.equal(evidence.corpus.version, '1.4.2');
  // Recompute the audited v1.4.2 snapshot from git (commit ec1ee3a9) — not the
  // live source: the audit evidence stays a historical, unedited snapshot.
  const auditedRaw = execFileSync('git', ['show', 'ec1ee3a9:docs/help/shall-help.v1.json'], { cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024 });
  const audited = JSON.parse(auditedRaw.toString('utf8'));
  assert.equal(evidence.corpus.sourceBytes, auditedRaw.length);
  assert.equal(evidence.corpus.sourceSha256, createHash('sha256').update(auditedRaw).digest('hex'));
  const auditedCounts = {
    articles: audited.articles.length,
    criticalSafety: audited.articles.filter((a) => a.criticalSafety).length,
    sectionsEn: audited.articles.reduce((n, a) => n + a.locales.en.body.length, 0),
    sectionsAr: audited.articles.reduce((n, a) => n + a.locales.ar.body.length, 0),
    examples: audited.articles.reduce((n, a) => n + (Array.isArray(a.examples) ? a.examples.length : 0), 0),
    interactiveEntries: audited.interactiveEntries.length,
    errorCodes: audited.errorCodes.length,
    flags: audited.flags.length,
    benchmarkQueries: audited.benchmark.queries.length,
  };
  assert.deepEqual({ articles: evidence.corpus.articles, criticalSafety: evidence.corpus.criticalSafety, sectionsEn: evidence.corpus.sectionsEn, sectionsAr: evidence.corpus.sectionsAr, examples: evidence.corpus.examples, interactiveEntries: evidence.corpus.interactiveEntries, errorCodes: evidence.corpus.errorCodes, flags: evidence.corpus.flags, benchmarkQueries: evidence.corpus.benchmarkQueries }, auditedCounts);
  assert.deepEqual(auditedCounts, { articles: 28, criticalSafety: 18, sectionsEn: 141, sectionsAr: 141, examples: 56, interactiveEntries: 55, errorCodes: 60, flags: 20, benchmarkQueries: 262 });
  for (const a of audited.articles) assert.equal(a.locales.en.body.length, a.locales.ar.body.length, `${a.id} EN=AR sections`);

  // The live source moved past v1.4.3 to v1.4.6 (PWR-10 help); the audit
  // evidence above is NOT edited to pretend it reviewed the fixed source.
  assert.equal(help.version, '1.4.6');
  assert.equal(help.articles.length, 30);
  assert.equal(help.articles.filter((a) => a.criticalSafety).length, 18);
  assert.equal(help.articles.reduce((n, a) => n + a.locales.en.body.length, 0), 160);
  assert.equal(help.articles.reduce((n, a) => n + a.locales.ar.body.length, 0), 160);
  assert.equal(help.articles.reduce((n, a) => n + (Array.isArray(a.examples) ? a.examples.length : 0), 0), 60);
  assert.equal(help.interactiveEntries.length, 101);
  assert.equal(help.errorCodes.length, 72);
  assert.equal(help.flags.length, 20);
  assert.equal(help.benchmark.queries.length, 262);
  for (const a of help.articles) assert.equal(a.locales.en.body.length, a.locales.ar.body.length, `${a.id} EN=AR sections`);
});

test('gate stays honest: reviewed:false, 18 critical pending, no verifiedAt fabricated', () => {
  assert.equal(help.reviewed, false);
  assert.equal(help.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(help.reviewQueue.status, 'pending-independent-review');
  assert.equal(help.reviewQueue.reviewed, false);
  assert.equal(help.reviewQueue.pendingCriticalArticles.length, 18);
  assert.equal(help.benchmark.reviewed, false);
  assert.equal(help.articles.filter((a) => a.verifiedAt !== null).length, 0);
  assert.equal(help.articles.filter((a) => a.verifiedBaseline !== null).length, 0);
  assert.equal(evidence.gate.helpGate, 'RED');
  assert.equal(evidence.gate.reviewed, false);
  assert.equal(evidence.gate.criticalReviewed, 0);
  assert.equal(evidence.gate.criticalTotal, 18);
  assert.equal(evidence.reviewer.namedHumanReviewer, null);
  assert.equal(evidence.reviewer.humanAttestation, null);
  assert.equal(evidence.verdict, 'FINDINGS');
  assert.equal(evidence.scope.sourceEdits, false);
});

test('per-critical-article verdict list covers exactly the 18 criticalSafety articles', () => {
  const criticalIds = help.articles.filter((a) => a.criticalSafety).map((a) => a.id).sort();
  const listed = evidence.perCriticalArticle.map((a) => a.articleId).sort();
  assert.deepEqual(listed, criticalIds);
  assert.equal(evidence.perCriticalArticle.length, 18);
  for (const row of evidence.perCriticalArticle) {
    assert.ok(['finding', 'no-finding-in-this-audit'].includes(row.verdict), `${row.articleId} verdict`);
    assert.ok(Array.isArray(row.findingIds));
    assert.ok(typeof row.checkedAgainst === 'string' && row.checkedAgainst.length > 10);
    assert.equal(row.humanAttestation, null);
    assert.equal(row.verifiedAt, null);
    assert.equal(row.verifiedBaseline, null);
    for (const id of row.findingIds) assert.ok(evidence.findings.some((f) => f.id === id), `${row.articleId} → ${id} resolves`);
  }
  const findingsRows = evidence.perCriticalArticle.filter((a) => a.verdict === 'finding');
  assert.deepEqual(findingsRows.map((a) => a.articleId).sort(), ['automations-and-schedules', 'backup-restore', 'remote-device-loss']);
  for (const row of evidence.perCriticalArticle.filter((a) => a.verdict === 'no-finding-in-this-audit')) assert.deepEqual(row.findingIds, []);
});

test('findings are open, sourced, remedied and honestly counted', () => {
  assert.equal(evidence.findings.length, 7);
  assert.deepEqual(evidence.findingsSummary, { total: 7, bySeverity: { high: 1, medium: 4, low: 2 }, open: 7, gateBlocking: 5 });
  assert.equal(new Set(evidence.findings.map((f) => f.id)).size, 7);
  for (const f of evidence.findings) {
    assert.match(f.id, /^W607-F0[1-7]$/);
    assert.ok(['high', 'medium', 'low'].includes(f.severity));
    assert.equal(f.status, 'open');
    assert.ok(typeof f.title === 'string' && f.title.length > 20);
    assert.ok(Array.isArray(f.evidence) && f.evidence.length > 0);
    assert.ok(f.evidence.every((e) => typeof e.path === 'string' && typeof e.quote === 'string' && e.quote.length > 10));
    assert.ok(typeof f.remedy === 'string' && f.remedy.length > 20);
  }
  assert.equal(evidence.findings.find((f) => f.severity === 'high').id, 'W607-F01');
  assert.deepEqual(evidence.findings.filter((f) => f.gateBlocking).map((f) => f.id), ['W607-F01', 'W607-F02', 'W607-F03', 'W607-F04', 'W607-F05']);
});

test('W607-F01 fixed in v1.4.3: rich-responses article/example say host wiring is live (no pending/inert copy)', () => {
  const rich = help.articles.find((a) => a.id === 'rich-responses');
  const en = rich.locales.en.body.map((s) => s.text).join('\n');
  const ar = rich.locales.ar.body.map((s) => s.text).join('\n');
  assert.ok(en.includes('The host wiring is live in this build'));
  assert.ok(en.includes('the app loads rich.css and binds a delegated createRichController'));
  assert.equal(/toolbar buttons .*inert|not loaded by the app yet|host .* has to load rich\.css|still pending/i.test(en), false);
  assert.ok(ar.includes('توصيل الاستضافة شغّال'));
  assert.equal(/لسه مؤجل|لسه مش محمّلين|مش شغالة/.test(ar), false);
  const richEx = rich.examples.map((e) => e.text).join('\n');
  assert.equal(/pending wiring slice|بيشتغلوا بس بعد شريحة توصيل/i.test(richEx), false);
  // Shipped host wiring still present in v3-client (not edited by this slice).
  assert.ok(client.includes("import { renderRichResponse, createViewPreferences, createRichController } from '/v3/render/index.js'"));
  assert.ok(client.includes("link.href = '/v3/rich.css'"));
  assert.ok(client.includes('createRichController(node, {'));
  // Pure contextual answers are fixed...
  const pure = fileText('packages/shall-product/src/contextualHelp.js');
  assert.ok(pure.includes('Host wiring is live'));
  assert.equal(pure.includes('The host UI wiring for the toolbar is still pending.'), false);
  for (const id of ['rich.response', 'rich.response.tables', 'rich.response.copy', 'rich.response.columns', 'rich.response.bidi']) {
    const a = answerContextualHelp({ helpId: id, locale: 'en' });
    assert.equal(a.ok, true);
    assert.equal(/pending|inert/i.test(a.plainAnswer), false, id + ' contextual answer has no pending/inert copy');
    assert.ok(/host wiring is live/i.test(a.plainAnswer), id + ' contextual answer says host wiring is live');
  }
  // ...and SW-614 synced the v3-client embedded contextual copy from the pure
  // v1.4.3 registry; the old pending-wiring sentence is gone.
  assert.equal(client.includes('The host UI wiring for the toolbar is still pending.'), false);
  const contextualStart = client.indexOf('const HELP_CONTEXTUAL = {');
  const contextualEnd = client.indexOf('\n};', contextualStart);
  const embeddedContextual = JSON.parse(client.slice(client.indexOf('{', contextualStart), contextualEnd + 2));
  for (const id of ['rich.response', 'rich.response.tables', 'rich.response.copy', 'rich.response.columns', 'rich.response.bidi']) {
    assert.equal(embeddedContextual[id].en.answer, answerContextualHelp({ helpId: id, locale: 'en' }).plainAnswer, `${id} embedded EN matches the pure registry`);
  }
  const richLive = evidence.liveAudit.richWiringObserved;
  assert.equal(richLive.richCssLoaded, true);
  assert.ok(richLive.blockToolbar > 0 && richLive.viewButtons > 0 && richLive.tables > 0);
  assert.equal(richLive.toggle.before, 'true');
  assert.ok(richLive.toggle.after.pressed.includes('false'));
  assert.ok(richLive.toggle.after.stored.includes('shall.rich.views.v1'));
  assert.equal(evidence.findings.find((f) => f.id === 'W607-F01').liveEvidence.richCssLoaded, true);
});

test('W607-F02 fixed in v1.4.3: Steer uses shipped steer/claimed and adds steer errorCodes lookup rows', () => {
  assert.equal(helpText.includes('(409 claimed-conflict)'), false);
  assert.ok(helpText.includes('(409 steer/claimed)'));
  const steer = help.articles.find((a) => a.id === 'steer-and-delivery-lifecycle');
  for (const code of ['steer/claimed', 'steer/revision-conflict', 'steer/cancelled', 'steer/invalid-state', 'steer/deleted', 'steer/owner-only', 'steer/invalid-input', 'steer/not-found', 'steer/command-conflict']) {
    const row = help.errorCodes.find((e) => e.code === code);
    assert.ok(row, 'steer error code row ' + code);
    assert.equal(row.articleId, 'steer-and-delivery-lifecycle');
    assert.ok(row.summary.en.trim() && row.summary.ar.trim(), 'bilingual summary ' + code);
    assert.ok(steer.errorCodes.includes(code), 'steer article lists ' + code);
  }
  assert.equal(help.errorCodes.filter((e) => String(e.code || '').startsWith('steer/')).length, 9);
  assert.ok(fileText('packages/shall-product/src/promptSteer.js').includes("fail('steer/claimed'"));
  assert.equal(fileText('packages/shall-product/src/promptSteer.js').includes('claimed-conflict'), false);
});

test('W607-F03 fixed in v1.4.3: remote-device-loss documents V7 pairing TTL/lockout/rate limits/UI', () => {
  assert.equal(helpText.includes('rate limiter yet'), false);
  const art = help.articles.find((a) => a.id === 'remote-device-loss');
  const en = art.locales.en.body.map((s) => s.text).join('\n');
  for (const needle of ['pairing-challenges', 'Pairing challenges (N)', 'Bridged desktop claim', 'Paired devices & credentials', '5 minutes', 'Five failed manual-code attempts', '20 per 10 minutes', '60 per minute per device', '10 per minute per device', 'Create pairing challenge']) {
    assert.ok(needle === 'pairing-challenges' ? art.anchors.includes(needle) : en.includes(needle), 'remote-device-loss covers ' + needle);
  }
  const rc = fileText('packages/shall-remote/src/remoteControl.js');
  assert.ok(rc.includes('pairingTtlMs: 5 * 60 * 1000'));
  assert.ok(rc.includes('manualMaxAttempts: 5'));
  assert.ok(rc.includes('pairingClaimsPerWindow: 20'));
  assert.ok(rc.includes("this.#consumeRate('pairing'"));
  assert.ok(rc.includes('commandsPerWindow: 60'));
  assert.ok(rc.includes('approvalsPerWindow: 10'));
  assert.ok(fileText('apps/local-runtime/src/app.js').includes("app.post('/api/v1/remote-control/pairings'"));
  assert.ok(client.includes('Pairing challenges ('));
  assert.ok(client.includes('Bridged desktop claim'));
  assert.ok(client.includes('Paired devices &amp; credentials ('));
});

test('W607-F04/F05 fixed in v1.4.3: isolated restore documented; Account security EN+AR article + contextual metadata', () => {
  const restoreArt = help.articles.find((a) => a.id === 'backup-restore');
  const restore = restoreArt.locales.en.body.map((s) => s.text).join('\n');
  const restoreAr = restoreArt.locales.ar.body.map((s) => s.text).join('\n');
  assert.ok(restoreArt.anchors.includes('isolated-restore'));
  for (const needle of ['Check isolated restore readiness', 'Preview isolated restore', 'Apply isolated restore', '/api/v1/v7/restore/readiness', 'single-use previewDigest', 'never replaced, promoted or merged', 'no runtime, scheduler or server starts', 'neutralised inside the restored database']) {
    assert.ok(restore.includes(needle), 'isolated restore EN covers ' + needle);
  }
  assert.ok(restoreAr.includes('استعادة معزولة'));
  assert.ok(client.includes('Isolated restore (new directory only)'));
  assert.ok(client.includes('Check isolated restore readiness'));
  assert.ok(client.includes('Preview isolated restore'));
  assert.ok(client.includes('Apply isolated restore…'));
  assert.ok(client.includes('/api/v1/v7/restore/readiness'));

  const acct = help.articles.find((a) => a.id === 'account-security');
  assert.ok(acct, 'account-security article exists');
  assert.equal(acct.criticalSafety, false, 'account-security is not a criticalSafety article (critical count stays 18)');
  assert.equal(acct.locales.en.body.length, 7);
  assert.equal(acct.locales.ar.body.length, 7);
  assert.equal(acct.anchors.includes('terminal-signed-out'), true);
  const acctEn = acct.locales.en.body.map((s) => s.text).join('\n');
  for (const needle of ['Grant consent', 'Withdraw consent', 'Revoke account', 'Delete account', 'recent sign-in', 'Re-authenticate with Google', 'Sign-in is disabled for this account', 'security tombstone, not a data purge', 'Account revoked', 'Account deleted']) {
    assert.ok(acctEn.includes(needle), 'account-security EN covers ' + needle);
  }
  const acctAr = acct.locales.ar.body.map((s) => s.text).join('\n');
  assert.ok(acctAr.includes('أمان الحساب'));
  assert.ok(acctAr.includes('Account revoked'));
  const ids = ['settings.account-security', 'settings.account-security.grant-consent', 'settings.account-security.withdraw-consent', 'settings.account-security.revoke', 'settings.account-security.delete', 'settings.account-security.recent-auth', 'settings.account-security.terminal'];
  for (const id of ids) {
    assert.ok(help.interactiveEntries.some((e) => e.helpId === id), 'interactive entry ' + id);
    for (const locale of ['en', 'ar']) {
      const a = answerContextualHelp({ helpId: id, locale });
      assert.equal(a.ok, true, id + '/' + locale);
      assert.equal(a.articleRef.articleId, 'account-security');
      assert.equal(a.fallbackUsed, false);
    }
  }
  // The historical SW-607 audit snapshot recorded no account-security DOM hook;
  // SW-614 has since wired the v1.4.3 account-security helpIds into v3-client.
  assert.equal(evidence.liveAudit.accountSecurityObserved?.helpTriggers?.length ?? 0, 0);
  assert.equal(client.includes('settings.account-security'), true);
  const contextualStart = client.indexOf('const HELP_CONTEXTUAL = {');
  const contextualEnd = client.indexOf('\n};', contextualStart);
  const embeddedContextual = JSON.parse(client.slice(client.indexOf('{', contextualStart), contextualEnd + 2));
  for (const id of ids) assert.ok(embeddedContextual[id], `${id} is embedded after SW-614`);
});

test('W607-F06/F07 fixed in v1.4.3: exact shipped smart-view/status labels; no internal w232 token', () => {
  const tree = help.articles.find((a) => a.id === 'workspace-tree').locales.en.body.map((s) => s.text).join('\n');
  const treeAr = help.articles.find((a) => a.id === 'workspace-tree').locales.ar.body.map((s) => s.text).join('\n');
  assert.ok(tree.includes('Running Now, Needs My Attention'));
  assert.ok(tree.includes('Action needed'));
  assert.equal(tree.includes('Running now, Needs attention'), false);
  assert.equal(tree.includes('Action Needed'), false);
  assert.ok(treeAr.includes('Running Now') && treeAr.includes('Needs My Attention') && treeAr.includes('Action needed'));
  const ui = fileText('apps/local-runtime/src/workspaceTreeUi.js');
  // w610 moved these labels to the localized [uiText key, English fallback]
  // pairs; the exact English fallback strings still ship verbatim.
  assert.ok(ui.includes("running_now: ['wtViewRunning', 'Running Now']"));
  assert.ok(ui.includes("needs_attention: ['wtViewAttention', 'Needs My Attention']"));
  assert.ok(fileText('apps/local-runtime/src/workspaceTree.js').includes("text: 'Action needed'"));
  assert.equal(helpText.includes('w232'), false);
  const sched = help.articles.find((a) => a.id === 'automations-and-schedules');
  assert.equal(sched.locales.en.body.map((s) => s.text).join('\n').includes('w232'), false);
  assert.equal(sched.locales.ar.body.map((s) => s.text).join('\n').includes('w232'), false);
});

test('live Chromium evidence records the required checks (honesty, EN/AR search, deep links, RTL, keyboard, 360/390px, contextual triggers)', () => {
  const live = evidence.liveAudit;
  assert.equal(live.honesty.reviewed, 'false');
  assert.equal(live.honesty.pendingReview, '18');
  assert.equal(live.honesty.coverage, 'red');
  assert.equal(live.honesty.offlinePackaged, 'false');
  assert.equal(live.honesty.articleStatusText, 'baseline-authored-unreviewed');
  assert.equal(live.honesty.criticalMarker, true);
  assert.equal(live.honesty.text.includes('Unreviewed baseline'), true);
  assert.equal(live.honesty.statusReviewed, false);
  assert.equal(live.honesty.statusCoverageStatus, 'red');
  assert.equal(live.honesty.statusPendingReview, 18);

  assert.equal(live.searchEn.length, 8);
  assert.ok(live.searchEn.every((r) => r.top1SlugMatches === true && r.total > 0));
  assert.equal(live.searchAr.length, 7);
  assert.ok(live.searchAr.every((r) => r.top1SlugMatches === true && r.total > 0));

  const goodLinks = live.deepLinks.filter((d) => d.expectSlug);
  assert.equal(goodLinks.length, 2);
  assert.ok(goodLinks.every((d) => d.slug === d.expectSlug && d.activeAnchor === d.expectAnchor && d.errorText === null));
  const negative = live.deepLinks.find((d) => !d.expectSlug);
  assert.ok(negative.errorText && negative.errorText.includes('not-a-real-anchor'));
  assert.equal(live.deepLinkHelpId.contextId, 'chat.steer');

  assert.equal(live.keyboard.escapedTrap, false);
  assert.equal(live.keyboard.wrapped, true);
  assert.equal(live.keyboard.shiftTabWrapped, true);
  assert.equal(live.keyboard.escapeReturnsToOpener, 'v3-input');
  assert.equal(live.keyboard.closed, true);

  assert.equal(live.arabic.documentDir, 'rtl');
  assert.equal(live.arabic.hostDir, 'rtl');
  assert.equal(live.arabic.hostLang, 'ar');
  assert.equal(live.arabic.article.locale, 'ar');
  assert.equal(live.arabic.article.dir, 'rtl');
  assert.ok(live.arabic.overflow.doc <= live.arabic.overflow.inner + 1);
  assert.equal(live.arabic.deepLink.slug, 'backup-restore');
  assert.equal(live.arabic.deepLink.activeAnchor, 'restore');
  assert.equal(live.arabic.deepLink.locale, 'ar');

  assert.deepEqual(live.mobile.map((m) => m.width), [390, 360]);
  for (const m of live.mobile) {
    assert.ok(m.doc <= m.inner + 1, `no horizontal overflow at ${m.width}px`);
    assert.ok(m.searchBox.visible);
    assert.equal(m.navDisplay, 'none');
    assert.equal(m.searchTop, 'emergency-stop#what');
    assert.ok(m.article && m.article.slug === 'emergency-stop');
    assert.ok(m.article.contentOverflow <= 0);
  }
  assert.ok(live.arabic.mobile390.doc <= live.arabic.mobile390.inner + 1);
  assert.equal(live.arabic.mobile390.contentOverflow, 0);

  assert.equal(live.contextual.tree.contextId, 'workspace.tree');
  assert.equal(live.contextual.tree.articleRef, 'workspace-tree#what');
  assert.equal(live.contextual.treeArchive.contextId, 'workspace.tree.archive');
  assert.equal(live.contextual.treeRestore.contextId, 'workspace.tree.restore');
  assert.ok(live.contextual.treeMenuTriggers.includes('workspace.tree.archive'));
  assert.ok(live.contextual.treeMenuTriggers.includes('workspace.tree.move'));
  assert.equal(live.contextual.rich.contextId, 'rich.response.tables');
  assert.equal(live.contextual.steer.contextId, 'chat.steer');
  assert.deepEqual(live.contextual.steerDialogDisabledTriggers, ['chat.steer.disabled']);
  assert.ok(live.contextual.steerDialogEnabledTriggers.includes('chat.steer'));
  assert.equal(live.contextual.restore.contextId, 'backup.restore');
});

test('H08 live re-run and validation runs are recorded honestly', () => {
  const h = evidence.h08InventoryRerun;
  assert.equal(h.counts.totalControls, 975);
  assert.equal(h.counts.withHelpHook, 937);
  assert.equal(h.counts.missingHelpHooks, 38);
  assert.equal(h.counts.helpHookCoveragePercent, 96.1);
  assert.equal(h.counts.status, 'RED');
  assert.equal(h.questionMarkTriggerCount, 119);
  assert.equal(h.ariaDescribedByHelpControls, 0);
  assert.equal(evidence.validationRuns.helpTestsBaseline.tests, 239);
  assert.equal(evidence.validationRuns.helpTestsBaseline.pass, 228);
  assert.equal(evidence.validationRuns.helpTestsBaseline.fail, 0);
  assert.equal(evidence.validationRuns.helpTestsBaseline.skipped, 11);
  assert.equal(evidence.validationRuns.helpTestsBaseline.keychainFree, true);
  assert.equal(evidence.validationRuns.independentReviewTest.tests, 13);
  assert.equal(evidence.validationRuns.independentReviewTest.fail, 0);
  assert.equal(evidence.validationRuns.helpTestsWithAudit.tests, 252);
  assert.equal(evidence.validationRuns.helpTestsWithAudit.pass, 240);
  assert.equal(evidence.validationRuns.helpTestsWithAudit.fail, 0);
  assert.equal(evidence.validationRuns.helpTestsWithAudit.skipped, 12);
  assert.equal(evidence.validationRuns.secretScan.passed, true);
  assert.equal(evidence.validationRuns.secretScan.findings, 0);
  assert.equal(evidence.validationRuns.gitDiffCheck.clean, true);
  assert.equal(evidence.validationRuns.fullNpmTestRun, false);
  assert.equal(evidence.validationRuns.keychainOrCredentialTestsRun, false);
});

test('evidence is reproducible and declares its limits (audit evidence, not a human attestation)', () => {
  assert.ok(Array.isArray(evidence.limits) && evidence.limits.length >= 6);
  assert.ok(evidence.limits.some((l) => /not a named human/i.test(l)));
  assert.ok(evidence.limits.some((l) => /full `npm test`/i.test(l)));
  assert.ok(evidence.limits.some((l) => /screen-reader/i.test(l)));
  assert.deepEqual(evidence.filesAdded, [
    'docs/implementation/workstreams/v7-help-independent-review-2026-12-23.md',
    'reports/evidence/v7-help-independent-review-2026-12-23.json',
    'apps/local-runtime/test/v7-help-independent-review.test.js',
  ]);
});

// ---------------------------------------------------------------------------
// OPT-IN live Chromium audit (default: skipped). Same shape as the run that
// produced evidence.liveAudit.rawSections (w607 probe at base f7863895).
// ---------------------------------------------------------------------------

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';

const require = createRequire(import.meta.url);
const RUN_LIVE = process.env.SHALL_W607_HELP_REVIEW_LIVE === '1';
let chromium = null;
if (RUN_LIVE) { try { chromium = require('playwright-core').chromium; } catch { /* left null; the opt-in test fails clearly below */ } }

test('opt-in live Chromium help audit (EN/AR search, deep links, RTL, keyboard, 360/390, contextual triggers)', { skip: !RUN_LIVE ? 'opt-in W607 independent help audit: set SHALL_W607_HELP_REVIEW_LIVE=1' : (chromium ? false : 'playwright-core not resolvable'), timeout: 600000 }, async () => {
  assert.ok(chromium, 'playwright-core is required for the opt-in live audit');

const OWNER = Object.freeze({ sub: 'google-sub-w607-help-review-owner', email: 'w607-help-review-owner@example.invalid', email_verified: true, name: 'W607 Help Review Owner' });
const CLIENT_ID = '1234567890-w607helpreview.apps.googleusercontent.com';
const CLIENT_SECRET = 'w607-help-review-test-only-client-secret';
const ISSUER = 'https://accounts.google.com';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}
async function waitUntil(fn, { timeout = 30000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout; let last = null;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}${last ? ': ' + last.message : ''}`);
    await sleep(interval);
  }
}

const out = { startedAt: new Date().toISOString(), sections: {}, errors: [] };
const tempBase = mkdtempSync(join(tmpdir(), 'shall-w607-help-review-'));
const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
const port = await reserveLoopbackPort();
const base = `http://127.0.0.1:${port}`;
let server; let browser; let idp; let runtime; let page; let context;

try {
  process.env.SHALL_OWNER_EMAIL = OWNER.email;
  process.env.SHALL_OWNER_NAME = OWNER.name;
  const { createApp } = await import('../src/app.js');
  const { serve } = await import('@hono/node-server');
  const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const { RICH_FIXTURE } = await import('./rich-live-fixture.js');
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    idp = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, clientSecret: CLIENT_SECRET,
      redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER], issuer: ISSUER,
    });
  } finally { delete process.env.SHALL_TEST_ONLY_IDP; }
  process.env.SHALL_GOOGLE_CLIENT_ID = CLIENT_ID;
  process.env.SHALL_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
  process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
  process.env.SHALL_AUTH_TEST_IDP = '1';
  process.env.SHALL_AUTH_TEST_DATA = '1';
  delete process.env.SHALL_AUTH_COOKIE_SECURE;
  delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

  runtime = createApp({ dbPath: join(tempBase, 'help-review.sqlite'), dataDir, autoStartScheduler: false, authTestIdp: idp, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0 });
  const migration = new AccountMigrationService(runtime.db, {
    verifyIdentity: async () => ({ verified: true, issuer: ISSUER, subject: OWNER.sub, verifiedAt: new Date().toISOString(), method: 'w607-help-review-fixture' }),
  });
  const ownerProof = migration.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = migration.prepareLink({ ownerUserId: runtime.bootstrap.owner.id, issuer: ISSUER, subject: OWNER.sub, idempotencyKey: 'w607-help-review-owner' });
  await migration.completeLink({ claimId: claim.id, proofToken: ownerProof.token, confirmation: { type: 'w607-help-review-fixture' } });

  server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
  await once(server, 'listening');
  browser = await chromium.launch({ headless: true });
  out.sections.environment = { browserVersion: await browser.version(), node: process.version, platform: process.platform, tempDirSynthetic: true };
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  page = await context.newPage();
  const pageErrors = []; const consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
  out.pageErrors = pageErrors; out.consoleErrors = consoleErrors;
  await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
  await page.locator('#v3-view [data-auth-action="signin"]').first().click();
  await waitUntil(async () => (await page.locator('#v3-account-button').innerText().catch(() => '')).includes(OWNER.name), { timeout: 30000, label: 'owner signed in' });
  await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });

  const fixture = await page.evaluate(async ({ messages, workspaceId }) => {
    const post = async (path, body) => {
      const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      let parsed = null; try { parsed = await res.json(); } catch {}
      return { status: res.status, body: parsed };
    };
    const ws = { status: 200 };
    const pr = await post('/api/v1/projects', { name: 'W607 Synthetic Rich Project', workspaceId });
    const projectId = pr.body?.project?.id || pr.body?.id || null;
    const cv = await post('/api/v1/conversations', { projectId, title: 'W607 rich readout (synthetic)' });
    const conversationId = cv.body?.id || null;
    const seeded = [];
    if (workspaceId && projectId && conversationId) {
      for (const m of messages) {
        const created = await post('/api/v1/prompts', { projectId, conversationId, promptText: m.prompt, title: m.title, mode: 'execute', priority: 'medium', queueOnly: true });
        if (created.body?.id) seeded.push({ id: created.body.id, output: m.output });
      }
    }
    return { workspaceId, projectId, conversationId, seeded, wsStatus: ws.status, prStatus: pr.status, cvStatus: cv.status, wsBody: ws.body, prBody: pr.body, cvBody: cv.body };
  }, { messages: RICH_FIXTURE.messages, workspaceId: runtime.bootstrap.workspaceId });
  for (const seeded of fixture.seeded || []) {
    runtime.db.prepare("UPDATE prompt_runs SET status='completed', output_text=?, model=?, provider=?, completed_at=? WHERE id=?")
      .run(seeded.output, 'synthetic-local-fixture', 'synthetic-fixture', new Date().toISOString(), seeded.id);
  }
  if (!fixture.projectId || !fixture.conversationId) throw new Error('rich fixture seed failed: ' + JSON.stringify({ ws: fixture.wsStatus, pr: fixture.prStatus, cv: fixture.cvStatus, wsBody: fixture.wsBody, prBody: fixture.prBody, cvBody: fixture.cvBody }));
  delete fixture.seeded;
  const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(fixture.workspaceId)}&projectId=${encodeURIComponent(fixture.projectId)}&experience=chat&view=chat`;
  await page.goto(`${chatUrl}&conversationId=${encodeURIComponent(fixture.conversationId)}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
  await page.waitForSelector('.rich-response[data-rich-output]', { state: 'visible', timeout: 30000 });

  // seed a queued prompt for the Steer trigger checks (signed-in same-origin fetch)
  const queued = await page.evaluate(async ({ projectId }) => {
    const res = await fetch('/api/v1/prompts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId, promptText: 'Synthetic queued prompt for W607 help review', title: 'W607 synthetic queued prompt', mode: 'ask', priority: 'medium', permissionMode: 'auto' }) });
    let body = null; try { body = await res.json(); } catch {}
    return { status: res.status, id: body?.id || null, promptStatus: body?.status || body?.prompt?.status || null };
  }, { projectId: fixture.projectId });
  out.sections.fixture = { ...fixture, seeded: undefined, queued };

  async function closeHelp() {
    if (await page.locator('#v3-help-center:not([hidden])').count()) {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.getElementById('v3-help-center')?.hidden === true, null, { timeout: 5000 }).catch(() => {});
      await sleep(150);
    }
  }
  async function openHelpF1() {
    await closeHelp();
    await page.locator('#v3-input').focus().catch(() => {});
    await page.keyboard.press('F1');
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(250);
  }
  async function searchUi(query) {
    await page.fill('#v3-help-search', query);
    await page.waitForFunction((q) => {
      const w = document.querySelector('[data-help-results="1"]');
      return w && w.textContent.includes(q) && document.querySelectorAll('.help-result-title').length > 0;
    }, query, { timeout: 20000 });
    return page.evaluate((q) => {
      const wrap = document.querySelector('[data-help-results="1"]');
      const first = document.querySelector('.help-result-title');
      return { query: q, total: Number(wrap?.getAttribute('data-help-total') || 0), topTitle: first?.textContent || null, topLink: first?.getAttribute('data-help-article') || null,
        top3: [...document.querySelectorAll('.help-result-title')].slice(0, 3).map((b) => ({ title: b.textContent, link: b.getAttribute('data-help-article') })) };
    }, query);
  }
  async function openContextFromTrigger(selector) {
    await closeHelp();
    const trig = page.locator(selector).first();
    await trig.click();
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-context', { state: 'visible', timeout: 15000 });
    await sleep(200);
    return page.evaluate(() => ({
      contextId: document.querySelector('.help-context')?.getAttribute('data-help-context-id') || null,
      title: document.querySelector('#help-context-title')?.textContent || null,
      answer: document.querySelector('.help-context-answer')?.textContent || null,
      articleRef: document.querySelector('[data-help-context-article]')?.getAttribute('data-help-context-article') || null,
      activeId: document.activeElement?.id || null,
    }));
  }

  // ============================== PHASE 1: EN boot / honesty / keyboard ==============================
  out.sections.initialEnglish = await page.evaluate(() => ({
    triggerIds: [...document.querySelectorAll('[data-help-trigger]')].reduce((m, el) => { const id = el.getAttribute('data-help-trigger'); m[id] = (m[id] || 0) + 1; return m; }, {}),
    treeKeys: [...document.querySelectorAll('#v3-workspace-tree-host [data-tree-key]')].map((e) => e.getAttribute('data-tree-key')).slice(0, 20),
    smartLabels: [...document.querySelectorAll('.wt-smart-view .wt-smart-label')].map((e) => e.textContent),
    richBlocks: document.querySelectorAll('.rich-response[data-rich-output]').length,
  }));
  await openHelpF1();
  out.sections.honestyHome = await page.evaluate(async () => {
    const honesty = document.getElementById('v3-help-honesty'); const host = document.getElementById('v3-help-center');
    const status = await (await fetch('/api/v1/help/status')).json();
    return { dir: host.getAttribute('dir'), lang: host.getAttribute('lang'), reviewed: honesty.getAttribute('data-help-reviewed'), pending: honesty.getAttribute('data-help-pending-review'), coverage: honesty.getAttribute('data-help-coverage'), offline: honesty.getAttribute('data-help-offline-packaged'),
      text: honesty.textContent, navCount: document.querySelectorAll('#v3-help-nav .help-nav-item').length, homeCount: document.querySelectorAll('.help-home-article').length,
      activeId: document.activeElement?.id || null, insideDialog: Boolean(document.activeElement?.closest?.('.help-dialog')), role: document.querySelector('.help-dialog')?.getAttribute('role'), ariaModal: document.querySelector('.help-dialog')?.getAttribute('aria-modal'),
      status };
  });

  // keyboard tab cycle inside the dialog
  out.sections.keyboard = await page.evaluate(() => {
    const d = document.querySelector('#v3-help-center .help-dialog');
    const sel = 'button:not([disabled]):not([hidden]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const list = [...d.querySelectorAll(sel)].filter((el) => el.getClientRects().length > 0 && !el.closest('[hidden]'));
    window.__w607Tabs = list;
    if (list[0]) list[0].focus();
    return { count: list.length, first: list[0]?.textContent?.trim().slice(0, 60) || list[0]?.getAttribute('aria-label') || null, last: list[list.length - 1]?.getAttribute('aria-label') || list[list.length - 1]?.textContent?.trim().slice(0, 60) || null };
  });
  let tabStops = 0; let escapedTrap = false; let wrapped = false;
  for (let i = 0; i < 160; i += 1) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => ({ inDialog: Boolean(document.activeElement?.closest?.('.help-dialog')), isFirst: window.__w607Tabs?.[0] === document.activeElement }));
    tabStops += 1;
    if (!info.inDialog) { escapedTrap = true; break; }
    if (info.isFirst && tabStops > 1) { wrapped = true; break; }
  }
  out.sections.keyboard.tabStops = tabStops; out.sections.keyboard.escapedTrap = escapedTrap; out.sections.keyboard.wrapped = wrapped;
  await page.evaluate(() => { window.__w607Tabs?.[0]?.focus(); });
  await page.keyboard.press('Shift+Tab');
  out.sections.keyboard.shiftTabWrapped = await page.evaluate(() => window.__w607Tabs ? window.__w607Tabs[window.__w607Tabs.length - 1] === document.activeElement : null);
  await page.keyboard.press('Escape');
  await sleep(250);
  out.sections.keyboard.escapeReturnsToOpener = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName || null);
  out.sections.keyboard.closed = await page.evaluate(() => document.getElementById('v3-help-center')?.hidden === true);

  // ============================== PHASE 2: EN search top results ==============================
  const enQueries = ['emergency stop everything', 'restore backup', 'workspace tree', 'rich responses', 'steer', 'context quality', 'release provenance', 'project health'];
  out.sections.searchEn = [];
  for (const q of enQueries) {
    try {
      await openHelpF1();
      const r = await searchUi(q);
      out.sections.searchEn.push(r);
    } catch (e) { out.sections.searchEn.push({ query: q, error: String(e && e.message || e) }); }
  }
  // click the first result of the last search ("project health") to confirm article navigation + honesty meta
  try {
    await page.locator('.help-result-title').first().click();
    await page.waitForSelector('.help-article[data-help-article-slug]', { state: 'visible', timeout: 15000 });
    await sleep(200);
    out.sections.articleFromSearch = await page.evaluate(() => ({
      slug: document.querySelector('.help-article')?.getAttribute('data-help-article-slug') || null,
      locale: document.querySelector('.help-article')?.getAttribute('data-help-article-locale') || null,
      title: document.querySelector('#v3-help-article-title')?.textContent || null,
      meta: document.querySelector('.help-article-meta')?.textContent || null,
      hash: location.hash,
    }));
  } catch (e) { out.sections.articleFromSearch = { error: String(e && e.message || e) }; }

  // open a critical article: critical safety marker and unreviewed status
  try {
    await openHelpF1();
    const r = await searchUi('emergency stop everything');
    await page.locator('.help-result-title').first().click();
    await page.waitForSelector('.help-article[data-help-article-slug="emergency-stop"]', { state: 'visible', timeout: 15000 });
    out.sections.criticalArticle = await page.evaluate(() => ({
      slug: document.querySelector('.help-article')?.getAttribute('data-help-article-slug') || null,
      meta: document.querySelector('.help-article-meta')?.textContent || null,
      statusText: document.querySelector('[data-help-article-status]')?.textContent || null,
      hasCriticalMarker: Boolean(document.querySelector('.help-critical')),
      anchors: [...document.querySelectorAll('[data-help-anchor]')].map((b) => b.getAttribute('data-help-anchor')).slice(0, 10),
      sectionCount: document.querySelectorAll('.help-section').length,
    }));
  } catch (e) { out.sections.criticalArticle = { error: String(e && e.message || e) }; }

  // ============================== PHASE 3: deep links ==============================
  out.sections.deepLinks = [];
  for (const [label, hashPart, expectSlug, expectAnchor] of [
    ['workspace-tree archive section', '#help=workspace-tree%23archive-restore-trash', 'workspace-tree', 'archive-restore-trash'],
    ['rich-responses views section', '#help=rich-responses%23views', 'rich-responses', 'views'],
    ['bad anchor control (negative)', '#help=emergency-stop%23not-a-real-anchor', null, null],
  ]) {
    try {
      await page.goto(chatUrl + hashPart, { waitUntil: 'domcontentloaded' });
      await sleep(300);
      await page.waitForSelector('#v3-help-center:not([hidden])', { state: 'visible', timeout: 20000 });
      if (expectSlug) await page.waitForSelector('.help-article[data-help-article-slug]', { state: 'visible', timeout: 15000 });
      await sleep(500);
      out.sections.deepLinks.push(await page.evaluate(({ label, expectSlug, expectAnchor }) => ({
        label, expectSlug, expectAnchor,
        slug: document.querySelector('.help-article')?.getAttribute('data-help-article-slug') || null,
        activeAnchor: document.querySelector('.help-section.is-target')?.getAttribute('data-help-section') || null,
        hash: location.hash,
        errorText: document.querySelector('[data-help-error]')?.textContent?.slice(0, 200) || null,
        title: document.querySelector('#v3-help-article-title')?.textContent || null,
      }), { label, expectSlug, expectAnchor }));
    } catch (e) { out.sections.deepLinks.push({ label, error: String(e && e.message || e) }); }
  }
  // contextual deep link by helpId on boot
  try {
    await page.goto(chatUrl + '#help-id=chat.steer', { waitUntil: 'domcontentloaded' });
    await sleep(300);
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-context', { state: 'visible', timeout: 20000 });
    out.sections.deepLinkHelpId = await page.evaluate(() => ({ contextId: document.querySelector('.help-context')?.getAttribute('data-help-context-id') || null, hash: location.hash, title: document.querySelector('#help-context-title')?.textContent || null }));
  } catch (e) { out.sections.deepLinkHelpId = { error: String(e && e.message || e) }; }
  await page.goto(`${chatUrl}&conversationId=${encodeURIComponent(fixture.conversationId)}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.rich-response[data-rich-output]', { state: 'visible', timeout: 30000 });
  await sleep(500);

  // ============================== PHASE 4: contextual triggers (tree / rich / steer / restore) ==============================
  const treeTrigger = await openContextFromTrigger('[data-help-trigger="workspace.tree"]');
  out.sections.treeContextual = { ...treeTrigger };
  try {
    await page.locator('[data-help-context-article]').first().click();
    await page.waitForSelector('.help-article[data-help-article-slug="workspace-tree"]', { state: 'visible', timeout: 15000 });
    out.sections.treeContextual.articleAfterReadSection = await page.evaluate(() => ({ slug: document.querySelector('.help-article')?.getAttribute('data-help-article-slug') || null, activeAnchor: document.querySelector('.help-section.is-target')?.getAttribute('data-help-section') || null }));
  } catch (e) { out.sections.treeContextual.articleError = String(e && e.message || e); }

  // tree action menu: archive / move triggers
  try {
    await closeHelp();
    const moreSel = await page.evaluate(() => { const p = document.querySelector('#v3-workspace-tree-host [data-tree-more^="project:"]'); return p ? p.getAttribute('data-tree-more') : null; });
    out.sections.treeMenu = { moreSel };
    if (moreSel) {
      await page.locator(`[data-tree-more="${moreSel}"]`).first().click();
      await page.waitForSelector('[data-tree-menu]', { state: 'visible', timeout: 10000 });
      await sleep(400);
      out.sections.treeMenu.triggerIds = await page.evaluate(() => [...document.querySelectorAll('[data-tree-menu] [data-help-trigger]')].map((e) => e.getAttribute('data-help-trigger')));
      out.sections.treeMenu.actions = await page.evaluate(() => [...document.querySelectorAll('[data-tree-menu] [data-tree-action]')].map((e) => e.getAttribute('data-tree-action')));
      // help trigger next to archive
      const hasArchiveTrigger = await page.locator('[data-tree-menu] [data-help-trigger="workspace.tree.archive"]').count();
      out.sections.treeMenu.hasArchiveTrigger = hasArchiveTrigger;
      if (hasArchiveTrigger) {
        out.sections.treeMenu.archiveContext = await page.evaluate(() => null);
        await page.locator('[data-tree-menu] [data-help-trigger="workspace.tree.archive"]').first().click();
        await page.waitForSelector('#v3-help-center:not([hidden]) .help-context', { state: 'visible', timeout: 10000 });
        out.sections.treeMenu.archiveContext = await page.evaluate(() => ({ contextId: document.querySelector('.help-context')?.getAttribute('data-help-context-id') || null, title: document.querySelector('#help-context-title')?.textContent || null }));
        await closeHelp();
      }
      // archive the project via the menu (reopen the menu if help closed it)
      if (!(await page.locator('[data-tree-menu]').count())) {
        await page.locator(`[data-tree-more="${moreSel}"]`).first().click();
        await page.waitForSelector('[data-tree-menu]', { state: 'visible', timeout: 10000 });
        await sleep(400);
      }
      if (await page.locator('[data-tree-menu] [data-tree-action="archive"]').count()) {
        await page.locator('[data-tree-menu] [data-tree-action="archive"]').first().click();
        await page.waitForSelector('[data-tree-impact-dialog]', { state: 'visible', timeout: 15000 });
        await sleep(400);
        out.sections.treeMenu.impactText = (await page.locator('[data-tree-impact-dialog]').textContent() || '').slice(0, 600);
        out.sections.treeMenu.impactTriggerIds = await page.evaluate(() => [...document.querySelectorAll('[data-tree-impact-dialog] [data-help-trigger]')].map((e) => e.getAttribute('data-help-trigger')));
        if (await page.locator('#wt-impact-keep').count()) await page.locator('#wt-impact-keep').check();
        await page.locator('#wt-impact-confirm').click();
        await page.waitForFunction((key) => { const el = document.querySelector(`[data-tree-key="${key}"]`); return el && el.getAttribute('data-tree-archived') === 'true'; }, moreSel, { timeout: 15000 });
        await page.locator('[data-tree-view="archived"]').click();
        await page.waitForSelector(`[data-tree-smart-list="archived"] [data-tree-more="${moreSel}"]`, { state: 'visible', timeout: 15000 });
        await page.locator(`[data-tree-smart-list="archived"] [data-tree-more="${moreSel}"]`).first().click();
        await page.waitForSelector('[data-tree-menu]', { state: 'visible', timeout: 10000 });
        await sleep(400);
        out.sections.treeMenu.restoreContextual = await (async () => {
          const count = await page.locator('[data-tree-menu] [data-help-trigger="workspace.tree.restore"]').count();
          if (!count) return { count };
          await page.locator('[data-tree-menu] [data-help-trigger="workspace.tree.restore"]').first().click();
          await page.waitForSelector('#v3-help-center:not([hidden]) .help-context', { state: 'visible', timeout: 10000 });
          const r = await page.evaluate(() => ({ count: 1, contextId: document.querySelector('.help-context')?.getAttribute('data-help-context-id') || null, title: document.querySelector('#help-context-title')?.textContent || null }));
          await closeHelp();
          return r;
        })();
        // restore via menu action
        if (await page.locator('[data-tree-menu] [data-tree-action="restore"]').count()) {
          await page.locator('[data-tree-menu] [data-tree-action="restore"]').first().click();
          await sleep(800);
        }
        await page.locator('[data-tree-view="all_workspaces"]').click().catch(() => {});
      }
    }
  } catch (e) { out.sections.treeMenu = { ...(out.sections.treeMenu || {}), error: String(e && e.stack || e) }; }

  // rich response: wiring evidence + triggers + working toggle
  try {
    out.sections.rich = await page.evaluate(() => ({
      richCssLoaded: Boolean(document.querySelector('link[href="/v3/rich.css"]')),
      richBlocks: document.querySelectorAll('.rich-response[data-rich-output]').length,
      blockToolbar: document.querySelectorAll('.rich-block-toolbar').length,
      viewButtons: document.querySelectorAll('[data-rich-view-button]').length,
      copyButtons: document.querySelectorAll('[data-rich-action]').length,
      triggers: [...document.querySelectorAll('[data-help-trigger^="rich."]')].reduce((m, e) => { const id = e.getAttribute('data-help-trigger'); m[id] = (m[id] || 0) + 1; return m; }, {}),
      tables: document.querySelectorAll('.rich-response table').length,
    }));
    // toggle Original on the first block and check state change
    const before = await page.evaluate(() => document.querySelector('.rich-response [data-rich-view-button]')?.getAttribute('aria-pressed'));
    const originalBtn = page.locator('.rich-response [data-rich-view-button="original"]').first();
    if (await originalBtn.count()) await originalBtn.click();
    await sleep(200);
    const after = await page.evaluate(() => ({ pressed: [...document.querySelectorAll('.rich-response [data-rich-view-button]')].slice(0, 3).map((b) => b.getAttribute('aria-pressed')), stored: Object.keys(localStorage).filter((k) => k.startsWith('shall.rich.views')) }));
    out.sections.rich.toggle = { before, after };
    const richTrigSel = await page.evaluate(() => { const t = document.querySelector('[data-help-trigger^="rich.response"]'); return t ? t.getAttribute('data-help-trigger') : null; });
    out.sections.rich.triggerSel = richTrigSel;
    if (richTrigSel) {
      out.sections.rich.contextual = await openContextFromTrigger(`[data-help-trigger="${richTrigSel}"]`);
      out.sections.rich.contextualHasPendingWiringClaim = /pending|still pending/i.test(out.sections.rich.contextual.answer || '');
      out.sections.rich.contextualSaysHostWiringIsLive = /Host wiring is live/i.test(out.sections.rich.contextual.answer || '');
    }
  } catch (e) { out.sections.rich = { ...(out.sections.rich || {}), error: String(e && e.stack || e) }; }

  // steer: queue tray + steer button + disabled contextual answer
  try {
    await closeHelp();
    const qToggle = page.locator('#v3-queue-ui [data-queue-toggle]').first();
    await qToggle.waitFor({ state: 'visible', timeout: 15000 });
    if ((await qToggle.getAttribute('aria-expanded')) !== 'true') { await qToggle.click(); await sleep(400); }
    await sleep(300);
    const steerSel = queued.id ? `[data-queue-steer="${queued.id}"]` : '[data-queue-steer]';
    await page.waitForSelector(steerSel, { state: 'visible', timeout: 15000 });
    out.sections.steer = await page.evaluate(() => ({
      triggers: [...document.querySelectorAll('#v3-queue-ui [data-help-trigger]')].reduce((m, e) => { const id = e.getAttribute('data-help-trigger'); m[id] = (m[id] || 0) + 1; return m; }, {}),
      steerButtons: document.querySelectorAll('[data-queue-steer]').length,
    }));
    out.sections.steer.contextual = await openContextFromTrigger(steerSel.replace(/^\[data-queue-steer="(.+)"\]$/, '[data-help-trigger="chat.steer"]'));
    await closeHelp();
    await page.locator(steerSel).first().click();
    await page.waitForSelector('#queue-steer-guidance', { state: 'visible', timeout: 10000 });
    out.sections.steer.confirmDisabled = await page.locator('#queue-steer-confirm').isDisabled();
    await sleep(150);
    out.sections.steer.dialogTriggersDisabled = await page.evaluate(() => [...document.querySelectorAll('#v3-modal [data-help-trigger], #queue-steer-guidance ~ [data-help-trigger]')].map((e) => e.getAttribute('data-help-trigger')));
    await page.locator('#queue-steer-guidance').fill('Synthetic W607 guidance for the next run');
    await sleep(250);
    out.sections.steer.confirmEnabledAfterText = !(await page.locator('#queue-steer-confirm').isDisabled());
    out.sections.steer.dialogTriggersEnabled = await page.evaluate(() => [...document.querySelectorAll('[data-help-trigger="chat.steer"], [data-help-trigger="chat.steer.disabled"]')].map((e) => e.getAttribute('data-help-trigger')).slice(-6));
    // cancel the dialog without steering
    if (await page.locator('#queue-steer-cancel').count()) await page.locator('#queue-steer-cancel').click();
  } catch (e) { out.sections.steer = { ...(out.sections.steer || {}), error: String(e && e.stack || e) }; }

  // restore (isolated restore controls in Settings -> V7 Data)
  try {
    await closeHelp();
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.locator('[data-v7-data-nav="v7-data"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-data', null, { timeout: 10000 });
    await sleep(800);
    out.sections.restore = await page.evaluate(() => ({
      controls: { readiness: document.querySelectorAll('[data-v7restore-readiness]').length, preview: document.querySelectorAll('[data-v7restore-preview]').length, apply: document.querySelectorAll('[data-v7restore-apply]').length },
      triggerIds: [...document.querySelectorAll('#v3-settings-v7-data [data-help-trigger]')].reduce((m, e) => { const id = e.getAttribute('data-help-trigger'); m[id] = (m[id] || 0) + 1; return m; }, {}),
    }));
    out.sections.restore.contextual = await openContextFromTrigger('[data-help-trigger="backup.restore"]');
    out.sections.settingsExtras = await page.evaluate(() => {
      const card = document.querySelector('[data-settings-card="account-security"]');
      const upd = document.querySelector('[data-settings-section="updates"]');
      return {
        accountSecurityCard: Boolean(card), accountSecurityHidden: card ? card.hasAttribute('hidden') : null,
        accountSecurityText: card ? (card.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 600) : null,
        accountSecurityTriggers: card ? [...card.querySelectorAll('[data-help-trigger]')].map((e) => e.getAttribute('data-help-trigger')) : [],
        accountSecurityButtons: card ? [...card.querySelectorAll('button')].map((b) => (b.textContent || '').trim()).slice(0, 10) : [],
        updatesExists: Boolean(upd), updatesHidden: upd ? upd.hasAttribute('hidden') : null,
        updatesTriggers: upd ? [...upd.querySelectorAll('[data-help-trigger]')].map((e) => e.getAttribute('data-help-trigger')) : [],
      };
    });
  } catch (e) { out.sections.restore = { ...(out.sections.restore || {}), error: String(e && e.stack || e) }; }

  // ============================== PHASE 5: Arabic RTL ==============================
  try {
    await closeHelp();
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => { localStorage.setItem('shall.v3.locale', 'ar'); });
    await page.goto(`${chatUrl}&conversationId=${encodeURIComponent(fixture.conversationId)}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await sleep(800);
    await page.locator('#v3-input').focus();
    await page.keyboard.press('F1');
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
    await sleep(400);
    out.sections.arabic = await page.evaluate(() => {
      const host = document.getElementById('v3-help-center'); const honesty = document.getElementById('v3-help-honesty');
      return { documentDir: document.documentElement.getAttribute('dir'), docLang: document.documentElement.getAttribute('lang'), hostDir: host.getAttribute('dir'), hostLang: host.getAttribute('lang'), honestyText: honesty?.textContent || '', navCount: document.querySelectorAll('#v3-help-nav .help-nav-item').length, homeCount: document.querySelectorAll('.help-home-article').length, searchDir: document.querySelector('#v3-help-search')?.getAttribute('dir'), overflow: { doc: document.documentElement.scrollWidth, inner: window.innerWidth }, dialogBox: (() => { const r = document.querySelector('.help-dialog')?.getBoundingClientRect(); return r ? { x: Math.round(r.x), w: Math.round(r.width) } : null; })() };
    });
    const arQueries = ['إيقاف الطوارئ', 'ازاي أوقف الوكيل؟', 'استعادة نسخة احتياطية', 'شجرة مساحة العمل', 'الردود الغنية', 'ستير', 'جودة السياق'];
    out.sections.arabic.searches = [];
    for (const q of arQueries) {
      try { await openHelpF1(); out.sections.arabic.searches.push(await searchUi(q)); }
      catch (e) { out.sections.arabic.searches.push({ query: q, error: String(e && e.message || e) }); }
    }
    await page.locator('.help-result-title').first().click();
    await page.waitForSelector('.help-article[data-help-article-slug]', { state: 'visible', timeout: 15000 });
    await sleep(300);
    out.sections.arabic.article = await page.evaluate(() => ({
      slug: document.querySelector('.help-article')?.getAttribute('data-help-article-slug') || null,
      locale: document.querySelector('.help-article')?.getAttribute('data-help-article-locale') || null,
      dir: document.querySelector('.help-article')?.getAttribute('dir') || null,
      title: document.querySelector('#v3-help-article-title')?.textContent || null,
      meta: document.querySelector('.help-article-meta')?.textContent || null,
      hash: location.hash,
      overflow: { doc: document.documentElement.scrollWidth, inner: window.innerWidth },
    }));
    await page.goto(chatUrl + '#help=backup-restore%23restore', { waitUntil: 'domcontentloaded' });
    await sleep(300);
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-article[data-help-article-slug]', { state: 'visible', timeout: 20000 });
    await sleep(400);
    out.sections.arabic.deepLink = await page.evaluate(() => ({ slug: document.querySelector('.help-article')?.getAttribute('data-help-article-slug') || null, locale: document.querySelector('.help-article')?.getAttribute('data-help-article-locale') || null, dir: document.querySelector('.help-article')?.getAttribute('dir') || null, activeAnchor: document.querySelector('.help-section.is-target')?.getAttribute('data-help-section') || null, title: document.querySelector('#v3-help-article-title')?.textContent || null, hash: location.hash }));
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(300);
    out.sections.arabic.mobile390 = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, inner: window.innerWidth, dialog: (() => { const r = document.querySelector('.help-dialog')?.getBoundingClientRect(); return r ? { x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height) } : null; })(), contentOverflow: (() => { const c = document.querySelector('.help-content'); return c ? c.scrollWidth - c.clientWidth : null; })(), searchVisible: Boolean(document.querySelector('#v3-help-search')?.getClientRects().length), navDisplay: getComputedStyle(document.querySelector('.help-nav')).display }));
  } catch (e) { out.sections.arabic = { ...(out.sections.arabic || {}), error: String(e && e.stack || e) }; }

  // ============================== PHASE 6: mobile 360/390 (EN) ==============================
  try {
    await closeHelp();
    await page.evaluate(() => { localStorage.setItem('shall.v3.locale', 'en'); });
    await page.goto(`${chatUrl}&conversationId=${encodeURIComponent(fixture.conversationId)}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await sleep(700);
    out.sections.mobile = [];
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      await sleep(250);
      await page.locator('#v3-input').focus().catch(() => {});
      await page.keyboard.press('F1');
      await page.waitForSelector('#v3-help-center:not([hidden]) .help-home-article', { state: 'visible', timeout: 20000 });
      await sleep(250);
      const state = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, inner: window.innerWidth, dialog: (() => { const r = document.querySelector('.help-dialog')?.getBoundingClientRect(); return r ? { x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height) } : null; })(), searchBox: (() => { const r = document.querySelector('#v3-help-search')?.getBoundingClientRect(); return r ? { w: Math.round(r.width), h: Math.round(r.height), visible: r.width > 0 && r.height > 0 } : null; })(), navDisplay: getComputedStyle(document.querySelector('.help-nav')).display, honestyVisible: Boolean(document.querySelector('#v3-help-honesty')?.getClientRects().length) }));
      state.width = width;
      try {
        const r = await searchUi('emergency stop everything');
        state.searchTop = r.topLink;
        await page.locator('.help-result-title').first().click();
        await page.waitForSelector('.help-article[data-help-article-slug]', { state: 'visible', timeout: 15000 });
        await sleep(250);
        state.article = await page.evaluate(() => ({ slug: document.querySelector('.help-article')?.getAttribute('data-help-article-slug') || null, doc: document.documentElement.scrollWidth, inner: window.innerWidth, dialog: (() => { const r = document.querySelector('.help-dialog')?.getBoundingClientRect(); return r ? { x: Math.round(r.x), w: Math.round(r.width) } : null; })(), contentOverflow: (() => { const c = document.querySelector('.help-content'); return c ? c.scrollWidth - c.clientWidth : null; })() }));
      } catch (e) { state.searchError = String(e && e.message || e); }
      out.sections.mobile.push(state);
      await closeHelp();
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  } catch (e) { out.sections.mobile = { error: String(e && e.stack || e) }; }

  out.finishedAt = new Date().toISOString();
  writeFileSync('/tmp/w607-live-results.json', JSON.stringify(out, null, 1));
  console.log('WROTE /tmp/w607-live-results.json', JSON.stringify(Object.keys(out.sections)));
} catch (e) {
  out.errors.push(String(e && e.stack || e));
  out.finishedAt = new Date().toISOString();
  writeFileSync('/tmp/w607-live-results.json', JSON.stringify(out, null, 1));
  console.log('PROBE ERROR', e && e.stack || e);
  process.exitCode = 1;
} finally {
  try { if (browser) await browser.close(); } catch {}
  try { if (server) { server.close(); await sleep(200); } } catch {}
  try { if (idp && typeof idp.close === 'function') await idp.close(); } catch {}
}

  assert.deepEqual(out.errors, []);
  assert.deepEqual(out.pageErrors, []);
  assert.equal(out.sections.honestyHome.reviewed, 'false');
  assert.equal(out.sections.honestyHome.pending, '18');
  assert.equal(out.sections.honestyHome.coverage, 'red');
  assert.equal(out.sections.keyboard.escapedTrap, false);
  assert.equal(out.sections.keyboard.wrapped, true);
  assert.equal(out.sections.keyboard.escapeReturnsToOpener, 'v3-input');
  assert.equal(out.sections.searchEn.length, 8);
  assert.ok(out.sections.searchEn.every((r) => r.topLink && !r.error));
  assert.equal(out.sections.arabic.searches.length, 7);
  assert.ok(out.sections.arabic.searches.every((r) => r.topLink && !r.error));
  assert.equal(out.sections.deepLinks.filter((d) => d.expectSlug).length, 2);
  assert.ok(out.sections.deepLinks.filter((d) => d.expectSlug).every((d) => d.slug === d.expectSlug && d.activeAnchor === d.expectAnchor));
  assert.equal(out.sections.arabic.hostDir, 'rtl');
  assert.equal(out.sections.arabic.article.dir, 'rtl');
  assert.deepEqual(out.sections.mobile.map((m) => m.width), [390, 360]);
  for (const m of out.sections.mobile) { assert.ok(m.doc <= m.inner + 1); assert.equal(m.searchTop, 'emergency-stop#what'); assert.ok(m.article && m.article.slug === 'emergency-stop'); }
  assert.equal(out.sections.treeContextual.contextId, 'workspace.tree');
  assert.equal(out.sections.treeMenu.archiveContext.contextId, 'workspace.tree.archive');
  assert.equal(out.sections.treeMenu.restoreContextual.contextId, 'workspace.tree.restore');
  assert.equal(out.sections.rich.contextual.contextId, 'rich.response.tables');
  assert.equal(out.sections.rich.richCssLoaded, true);
  assert.ok(out.sections.rich.viewButtons > 0 && out.sections.rich.blockToolbar > 0);
  assert.equal(out.sections.rich.toggle.before, 'true');
  assert.ok(out.sections.rich.toggle.after.pressed.includes('false'));
  assert.ok(out.sections.rich.toggle.after.stored.includes('shall.rich.views.v1'));
  // W761-F8: v1.4.3+ replaced the old "host UI wiring is still pending"
  // contextual wording with "Host wiring is live…". The live audit must now
  // prove the stale claim is gone (and the live statement is present), not
  // require the obsolete pending wording.
  assert.equal(out.sections.rich.contextualHasPendingWiringClaim, false, 'rich contextual answer no longer claims host wiring is pending');
  assert.equal(out.sections.rich.contextualSaysHostWiringIsLive, true, 'rich contextual answer states the host wiring is live');
  assert.equal(out.sections.steer.contextual.contextId, 'chat.steer');
  assert.deepEqual(out.sections.steer.dialogTriggersDisabled, ['chat.steer.disabled']);
  assert.equal(out.sections.restore.contextual.contextId, 'backup.restore');
  assert.equal(out.sections.settingsExtras.accountSecurityCard, true);
  // W761-F8: SW-614 wired the v1.4.3 account-security helpIds into the
  // Settings card (the historical SW-607 audit snapshot predates that). The
  // card must now carry the account-security contextual triggers, not [].
  assert.deepEqual(
    [...new Set(out.sections.settingsExtras.accountSecurityTriggers)].sort(),
    [
      'settings.account-security', 'settings.account-security.recent-auth',
      'settings.account-security.grant-consent', 'settings.account-security.withdraw-consent',
      'settings.account-security.revoke', 'settings.account-security.delete',
    ].sort(),
    'the account-security Settings card exposes the six SW-614 contextual help triggers',
  );
});
