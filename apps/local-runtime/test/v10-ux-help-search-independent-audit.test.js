// w675 UX-HELP-AUDIT — independent, read-only re-audit of w667: initial commit
// 776749ef plus the w675 audit-fix top-up c4f8a668, against base 11f90ecb.
// Keychain-free, network-free, browser-free: reads files, imports the pure and
// runtime modules, serves only in-process Hono requests and writes one
// temporary source copy for the context-limit check.
//
// Verdict: PASS — findings F1-F6 from the first audit are FIXED in c4f8a668
// and retested here (details in
// docs/implementation/workstreams/v10-ux-help-search-independent-audit.md).
// Help stays RED: reviewed:false / 18 critical pending / H08 1039-997-42-164.
//
// Run:
//   node --test apps/local-runtime/test/v10-ux-help-search-independent-audit.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import {
  buildHelpIndex,
  searchHelp,
  benchmarkHelp,
  checkHelpCoverage,
} from '../../../packages/shall-product/src/helpCenter.js';
import { auditHelpQuality, detectUnsafeHelpPatterns } from '../../../packages/shall-product/src/helpQuality.js';
import { buildHelpBundle, computeHelpBundleExportDigest, helpSourceHash } from '../../../packages/shall-product/src/helpBundle.js';
import {
  createHelpRuntime,
  registerHelpRoutes,
  HELP_RUNTIME_CONTEXT_SCHEMA,
  HELP_RUNTIME_LIMITS,
} from '../src/helpRuntime.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const HELP_PATH = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const H08_PATH = join(REPO_ROOT, 'reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json');
const HELP_RAW = readFileSync(HELP_PATH);
const HELP = JSON.parse(HELP_RAW.toString('utf8'));
const HELP_INDEX = buildHelpIndex(HELP);
const H08 = JSON.parse(readFileSync(H08_PATH, 'utf8'));
const NOW = '2026-12-23T00:00:00Z';
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const articleById = new Map(HELP.articles.map((entry) => [entry.id, entry]));
const localeText = (id, locale) => articleById.get(id).locales[locale].body.map((section) => section.text).join('\n');
const sectionOf = (article, locale, id) => {
  const section = article.locales[locale].body.find((row) => row.id === id);
  assert.ok(section, `${article.id} ${locale} has section ${id}`);
  return section;
};

// Independent re-derivation of the scope -> article ids mapping (source order).
function expectedScopeArticleIds(scope) {
  let ids = null;
  const narrow = (next) => {
    const set = new Set(next);
    ids = ids === null ? set : new Set([...ids].filter((id) => set.has(id)));
  };
  if (scope.screen) narrow(HELP.articles.filter((a) => Array.isArray(a.screens) && a.screens.includes(scope.screen)).map((a) => a.id));
  if (scope.helpId) narrow(HELP.interactiveEntries.filter((e) => e.helpId === scope.helpId).map((e) => e.articleId));
  if (scope.articleId) narrow(HELP.articles.filter((a) => a.id === scope.articleId).map((a) => a.id));
  if (scope.anchor) {
    narrow(HELP.articles.filter((a) => (Array.isArray(a.anchors) && a.anchors.includes(scope.anchor))
      || Object.values(a.locales || {}).some((content) => Array.isArray(content.body)
        && content.body.some((section) => section.id === scope.anchor))).map((a) => a.id));
  }
  if (ids === null) return null;
  return HELP.articles.filter((a) => ids.has(a.id)).map((a) => a.id);
}

// ---------------------------------------------------------------------------
// 1. Source identity + honesty pins: content-only change, Help stays RED.
// ---------------------------------------------------------------------------

test('AUDIT-01 w667 + w675 top-up source identity + structural digests: content moved, review/helpIds/benchmark/H08 did not', () => {
  assert.equal(HELP.schema, 'shall.help.source.v1');
  assert.equal(HELP.version, '1.4.6');
  assert.equal(HELP.updatedAt, '2026-12-23');
  assert.equal(HELP_RAW.byteLength, 624421);
  assert.equal(sha256(HELP_RAW), '0258c2a914bdf58a02e901e68b3069e568ca211ffe961d13bb095198418cff7f');
  assert.equal(helpSourceHash(HELP), 'd6a558770c9cfb938c91cb6249436e29933f7ad33469ec823da8b3a21297f204');

  // Counts held constant by the w667 content correction.
  assert.equal(HELP.articles.length, 30);
  assert.equal(HELP.articles.filter((entry) => entry.criticalSafety === true).length, 18);
  assert.equal(HELP.articles.reduce((n, entry) => n + entry.locales.en.body.length, 0), 160);
  assert.equal(HELP.articles.reduce((n, entry) => n + entry.locales.ar.body.length, 0), 160);
  assert.equal(HELP.articles.reduce((n, entry) => n + (entry.examples?.length ?? 0), 0), 60);

  // These source subtrees were NOT touched by the w667 content edit (digests
  // captured from base 11f90ecb and recomputed on HEAD with the same JSON).
  const digestOf = (value) => sha256(JSON.stringify(value));
  assert.equal(digestOf(HELP.interactiveEntries), '8a15f608db1cd18945d37b18a699a6506d1b58cef94d0c746bb0560333a6b68c');
  assert.equal(digestOf(HELP.reviewQueue), '515ac4bbaab6104cb5cf77150bbbcb293f3c1af2dda04449e02d846a345245b8');
  assert.equal(digestOf(HELP.benchmark), '40f3004016714f9d468471bab7cdec11c2144826aafe41304d6926ed65471e96');
  assert.equal(digestOf(HELP.errorCodes), '4cfade18b482c8cadcc862db83fd6bb95008a8a3fa14d407f9a3d09be4fd18b1');
  assert.equal(digestOf(HELP.flags), 'c621e0aa0861233286c3f031c28f5e72dbe57d240acf04b36521f7708217ba9c');
  assert.equal(digestOf(HELP.localeDirections), '611c289a059b86fd9da09015ee9cbadbb63b4d894b8871d06390baba90988ced');
  assert.equal(HELP.interactiveEntries.length, 101);
  assert.equal(HELP.benchmark.queries.length, 262);

  // Honesty: reviewed:false, every verification timestamp still null.
  assert.equal(HELP.reviewed, false);
  assert.equal(HELP.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(HELP.reviewQueue.reviewed, false);
  assert.equal(HELP.reviewQueue.status, 'pending-independent-review');
  assert.deepEqual(HELP.reviewQueue.pendingCounts, { articles: 30, criticalArticles: 18 });
  assert.equal(HELP.reviewQueue.pendingCriticalArticles.length, 18);
  assert.equal(HELP.articles.filter((entry) => entry.verifiedAt !== null || entry.verifiedBaseline !== null).length, 0);
  assert.equal(HELP.benchmark.reviewed, false);
  assert.equal(HELP.benchmark.reviewedBy, null);
  assert.equal(HELP.benchmark.reviewedAt, null);

  const benchmark = benchmarkHelp(HELP_INDEX, HELP.benchmark.queries);
  assert.equal(benchmark.reviewed, false);
  assert.equal(benchmark.total, 262);
  assert.equal(benchmark.top1Hit, 262);
  assert.equal(benchmark.top3Hit, 262);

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

  // w667 new prose stays clean under the help sanitizer (0 hits before, 0 now).
  let unsafe = 0;
  for (const article of HELP.articles) {
    for (const content of Object.values(article.locales)) for (const section of content.body) unsafe += detectUnsafeHelpPatterns(section.text).length;
    for (const example of article.examples || []) unsafe += detectUnsafeHelpPatterns(example.text).length;
  }
  assert.equal(unsafe, 0, 'no help sanitizer rule hit in body text or examples');

  // The sealed H08 inventory file is byte-identical to base and still RED.
  assert.equal(sha256(readFileSync(H08_PATH)), '5b275cfa7b6b2caac83e712d1a330fe536998e922514fbd3936b64073de8a48c');
  assert.equal(H08.inventory.controlCount, 1039);
  assert.equal(H08.counts.totalControls, 1039);
  assert.equal(H08.counts.withHelpHook, 997);
  assert.equal(H08.counts.missingHelpHooks, 42);
  assert.equal(H08.counts.helpHookCoveragePercent, 95.96);
  assert.equal(H08.counts.status, 'RED');
  assert.equal(H08.counts.ok, false);
  assert.equal(H08.helpUi.questionMarkTriggerCount, 164);
  assert.equal(H08.helpUi.questionMarkHelpTriggers.length, 164);
});

test('AUDIT-02 runtime status/meta keeps Help RED and the historical evidence digests are still historical', () => {
  const runtime = createHelpRuntime();
  const status = runtime.getStatus();
  assert.equal(status.available, true);
  assert.equal(status.readOnly, true);
  assert.equal(status.noAction, true);
  assert.equal(status.writes, false);
  assert.equal(status.network, false);
  assert.equal(status.reviewed, false);
  assert.equal(status.coverageStatus, 'red');
  assert.equal(status.coverageOk, false);
  assert.equal(status.pendingReview, 18);
  assert.equal(status.pendingReviewArticles, 30);
  assert.equal(status.releaseReady, false);
  assert.equal(status.review.reviewed, false);
  assert.equal(status.review.qualifies, false);
  assert.equal(status.review.criticalTotal, 18);
  assert.equal(status.review.criticalVerified, 0);
  assert.equal(status.review.benchmarkReviewed, false);
  assert.equal(status.validation.ok, true);
  assert.equal(status.validation.failures, 0);
  assert.equal(status.validation.coverageOk, false);
  assert.equal(status.validation.reviewReady, false);
  assert.equal(status.validation.releaseReady, false);
  assert.equal(status.packaged, false);
  assert.equal(status.offlinePackaged, false);
  assert.equal(status.source.sha256, undefined);

  // Sealed evidence snapshots were not rewritten. They still carry the old
  // v1.4.6 source digest while the live source moved to b424d19d… (w667 + w675 fix).
  const h08Validation = JSON.parse(readFileSync(join(REPO_ROOT, 'reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json'), 'utf8'));
  assert.equal(h08Validation.pinnedInputs.helpSourceSha256, 'cda7202db5071dd6d7a1d85980727404ea02d0018ccf98d7cf122b6096a144d2');
  assert.equal(h08Validation.pinnedInputs.helpSourceVersion, '1.4.6');
  assert.equal(h08Validation.pinnedInputs.helpSourceReviewed, false);
  const dedicated = JSON.parse(readFileSync(join(REPO_ROOT, 'reports/evidence/v7-help-new-ui-dedicated-content-2026-12-23.json'), 'utf8'));
  assert.equal(dedicated.source.sha256, 'cda7202db5071dd6d7a1d85980727404ea02d0018ccf98d7cf122b6096a144d2');
  assert.equal(dedicated.source.bytes, 607089);
  assert.equal(dedicated.source.semanticSourceHash, 'dd7342f607b9070cba8fb2b2e9fd8b2b3943d5df982e830592a76cff62762afa');
  const pwr = JSON.parse(readFileSync(join(REPO_ROOT, 'reports/evidence/v7-help-pwr-v146-2026-12-23.json'), 'utf8'));
  assert.equal(pwr.source.sha256, 'cda7202db5071dd6d7a1d85980727404ea02d0018ccf98d7cf122b6096a144d2');
  assert.equal(pwr.source.bytes, 607089);
  assert.equal(pwr.source.semanticHash, 'dd7342f607b9070cba8fb2b2e9fd8b2b3943d5df982e830592a76cff62762afa');
});

// ---------------------------------------------------------------------------
// 2. Copy claims are traceable to the shipped product source (static read).
// ---------------------------------------------------------------------------

test('AUDIT-03 workspace-tree DnD/RTL/themes copy matches the shipped constants and rules; stale claims stay gone', () => {
  const uiSrc = readFileSync(join(REPO_ROOT, 'apps/local-runtime/src/workspaceTreeUi.js'), 'utf8');
  const clientSrc = readFileSync(join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js'), 'utf8');
  const en = localeText('workspace-tree', 'en');
  const ar = localeText('workspace-tree', 'ar');

  // Stale claims removed in EN + AR.
  for (const stale of ['drag-and-drop is not implemented', 'English-only in this build', 'no Arabic or RTL tree labels yet']) {
    assert.equal(en.includes(stale), false, `stale EN claim gone: ${stale}`);
  }
  for (const stale of ['السحب والإفلات مش متطبّق', 'بالإنجليزي بس في الإصدار ده', 'مفيش تسميات عربية أو RTL للشجرة لسه']) {
    assert.equal(ar.includes(stale), false, `stale AR claim gone: ${stale}`);
  }

  // w675 F4 fixed: self / missing-target drops are silent, with no outline and
  // no announcement; the old over-broad "Invalid targets (yourself, ..." wording is gone.
  assert.ok(en.includes('dropping a row on itself (or on a missing target) is ignored silently, with no outline and no announcement'));
  assert.ok(ar.includes('إفلات الصف على نفسه (أو على هدف مش موجود) فبيتجاهل بهدوء من غير إطار ولا إعلان'));
  assert.equal(en.includes('Invalid targets (yourself'), false);
  assert.equal(ar.includes('الوجهات المرفوضة (نفس العنصر'), false);
  assert.equal(en.includes('the workspace itself'), false);
  assert.ok(clientSrc.includes("['self', 'source-missing', 'target-missing'].includes(drag.plan.reason)"), 'self/missing targets skip the invalid outline');
  assert.ok(clientSrc.includes("plan.reason !== 'self'"), 'self/missing targets skip the announcement');

  // Numbers and mechanics spoken about in the article exist in the product.
  assert.match(clientSrc, /const WORKSPACE_TREE_DRAG_THRESHOLD = 6;/);
  assert.match(clientSrc, /const WORKSPACE_TREE_HOVER_EXPAND_MS = 600;/);
  assert.match(uiSrc, /dragEnabled: view === 'all_workspaces' \|\| view === 'tree'/);
  assert.match(uiSrc, /export function planTreeDrop/);
  for (const reason of ["'cycle'", "'archived'", "'duplicate-target'", "'repo-project-mismatch'", "'workspace-not-movable'"]) {
    assert.ok(uiSrc.includes(`reason: ${reason}`), `planTreeDrop reason ${reason} exists`);
  }
  assert.match(clientSrc, /expectedRevision: move\.revision/);
  assert.match(clientSrc, /wt\.optimistic = before;/);
  assert.match(clientSrc, /if \(wt\.optimistic\) \{ wt\.snapshot = wt\.optimistic; wt\.optimistic = null; workspaceTreeBuildModel\(\); \}/);
  assert.match(clientSrc, /wtDndRolledBackRevision/);
  assert.match(clientSrc, /const WORKSPACE_TREE_PIN_ORDER_KEY = 'shall\.v3\.workspaceTree\.pinOrder';/);
  assert.match(uiSrc, /data-tree-unpin="\$\{esc\(pin\.key\)\}"/);
  assert.match(clientSrc, /if \(e\.pointerType === 'touch'\) return;\n  if \(e\.target\.closest\('\[data-tree-toggle\], \[data-tree-more\], \[data-tree-unpin\]'\)\) return;/);
  assert.match(clientSrc, /if \(wt\.view !== 'all_workspaces' && wt\.view !== 'tree'\) return;/);

  // Arabic/RTL + themes: applyLocale flips dir and re-renders the tree.
  assert.match(clientSrc, /document\.documentElement\.dir = next === 'ar' \? 'rtl' : 'ltr'/);
  assert.match(clientSrc, /&& workspaceTreeUiAvailable\(\)\) renderWorkspaceTree\(\);/);
  for (const themeLabel of ['data-theme-set="system"', 'data-theme-set="light"', 'data-theme-set="dark"', 'data-theme-set="midnight"', 'data-theme-set="high-contrast"']) {
    assert.ok(clientSrc.includes(themeLabel), `live theme control ${themeLabel} exists`);
  }
  assert.ok(clientSrc.includes('Warm light') && clientSrc.includes('Refined dark') && clientSrc.includes('Midnight') && clientSrc.includes('High contrast'));
  assert.match(clientSrc, /const SETTINGS_FONT_SCALE_MIN = 75;/);
  assert.match(clientSrc, /const SETTINGS_FONT_SCALE_MAX = 150;/);
  assert.match(clientSrc, /const CUSTOM_THEME_KEY = 'shall\.v3\.customTheme';/);
  const registrySrc = readFileSync(join(REPO_ROOT, 'apps/local-runtime/src/settingsRegistry.js'), 'utf8');
  assert.match(registrySrc, /sources: \[\{ type: 'localStorage', key: 'shall\.v3\.fontScale' \}\]/);
  assert.match(registrySrc, /sources: \[\{ type: 'localStorage', key: 'shall\.v3\.locale' \}\]/);
  assert.match(registrySrc, /sources: \[\{ type: 'localStorage', key: 'shall\.v3\.theme' \}\]/);

  // Every Arabic wt* key used by the tree pane actually exists in UI_TEXT_AR.
  const dictStart = clientSrc.indexOf('const UI_TEXT_AR = {');
  assert.ok(dictStart > 0, 'UI_TEXT_AR object is present');
  let i = clientSrc.indexOf('{', dictStart); let depth = 0; let j = i; let quote = null; let escaped = false;
  for (; j < clientSrc.length; j += 1) {
    const ch = clientSrc[j];
    if (quote) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth += 1; else if (ch === '}') { depth -= 1; if (depth === 0) { j += 1; break; } }
  }
  const arDict = clientSrc.slice(i, j);
  const haveKeys = new Set([...arDict.matchAll(/^\s*(wt[A-Za-z0-9]+):/gm)].map((m) => m[1]));
  const usedKeys = new Set();
  for (const m of uiSrc.matchAll(/\btx\(t, '([^']+)'/g)) usedKeys.add(m[1]);
  for (const m of uiSrc.matchAll(/['"](wt[A-Z][A-Za-z0-9]+)['"]/g)) usedKeys.add(m[1]);
  const missingKeys = [...usedKeys].filter((key) => key.startsWith('wt') && !haveKeys.has(key));
  assert.deepEqual(missingKeys, [], 'no untranslated wt* key used by the tree pane');
  assert.ok(haveKeys.size >= 134, `UI_TEXT_AR has the wt* keys (${haveKeys.size})`);

  // Copy still says the actual facts (EN + AR anchors).
  for (const needle of ['drag project, repo, folder and chat rows with the mouse or pen', '6 px', '600 ms', 'expectedRevision', '409 conflict', '× Unpin button', 'dir=rtl', 'Arabic', 'High contrast', '75–150%', 'localStorage']) {
    assert.ok(en.includes(needle), `workspace-tree EN still states ${needle}`);
  }
  for (const needle of ['بالماوس أو القلم', 'expectedRevision', '× Unpin', 'dir=rtl', 'High contrast', '75%', 'localStorage']) {
    assert.ok(ar.includes(needle), `workspace-tree AR still states ${needle}`);
  }
});

test('AUDIT-04 composer, inline queue, one-route experiences, rich bidi copy matches the shipped code', () => {
  const clientSrc = readFileSync(join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js'), 'utf8');
  const routeSrc = readFileSync(join(REPO_ROOT, 'apps/local-runtime/src/experienceRoute.js'), 'utf8');
  const richCss = readFileSync(join(REPO_ROOT, 'packages/shall-render/src/rich.css'), 'utf8');
  const sendEn = sectionOf(articleById.get('home-and-chat'), 'en', 'send').text;
  const sendAr = sectionOf(articleById.get('home-and-chat'), 'ar', 'send').text;
  const codeEn = sectionOf(articleById.get('code-game-files'), 'en', 'code').text;
  const codeAr = sectionOf(articleById.get('code-game-files'), 'ar', 'code').text;
  const bidiEn = sectionOf(articleById.get('rich-responses'), 'en', 'bidi-accessibility').text;
  const bidiAr = sectionOf(articleById.get('rich-responses'), 'ar', 'bidi-accessibility').text;

  // Shared composer facts in code.
  assert.match(clientSrc, /function draftKey\(tab = state\.primaryTab \|\| 'chat', projectId = state\.projectId, conversationId = state\.conversationId\) \{ return `shall\.v3\.draft\.\$\{projectId \|\| 'none'\}\.\$\{conversationId \|\| 'new'\}\.\$\{tab\}`; \}/);
  assert.match(clientSrc, /ta\.style\.height = Math\.min\(210, Math\.max\(27, ta\.scrollHeight\)\) \+ 'px';/);
  assert.match(clientSrc, /if \(EXPERIENCE_IDS\.includes\(view\)\) restoreDraft\(next\.experience\);/);
  // marketplace (commercial integration) is now the fourth experience.
  assert.match(routeSrc, /export const EXPERIENCES = Object\.freeze\(\['chat', 'code', 'game', 'marketplace'\]\);/);
  assert.match(routeSrc, /function switchExperience\(state, action, auth\) \{/);
  assert.match(routeSrc, /workspaceId: state\.route\.workspaceId,\n\s+experience,\n\s+projectId: state\.route\.projectId,/);
  assert.match(routeSrc, /const validated = repairRetainedCandidate\(candidate, \{/);

  // Inline queue tray facts in code.
  assert.match(clientSrc, /function queueTrayHtml\(\) \{/);
  assert.match(clientSrc, /data-queue-toggle aria-expanded="\$\{open \? 'true' : 'false'\}"/);
  assert.match(clientSrc, /composerGoalStripHtml\(\) \+ queueTrayHtml\(\)/);
  assert.match(clientSrc, /if \(composer && composer\.parentNode === wrap\) wrap\.insertBefore\(box, composer\);/);
  assert.match(clientSrc, /const canMutate = row\.status !== 'running';/);
  // w668/w677: inline steerability moved into queueRowSteerable(row). The
  // helper keeps the same queued/waiting rule and also excludes tombstoned or
  // cancel-requested rows, so assert both the call site and the full predicate.
  assert.match(clientSrc, /const canSteer = queueRowSteerable\(row\);/);
  assert.match(clientSrc, /function queueRowSteerable\(row\) \{\n  return Boolean\(row\) && \['queued', 'waiting'\]\.includes\(row\.status\) && !row\.tombstoned\n    && Number\(row\.cancel_requested \?\? 0\) === 0;\n\}/);
  assert.match(clientSrc, /data-queue-edit="\$\{esc\(row\.id\)\}"\$\{canMutate \? '' : ' disabled'\}/);
  assert.match(clientSrc, /data-queue-send-now="\$\{esc\(row\.id\)\}"\$\{canMutate \? '' : ' disabled'\}/);
  assert.match(clientSrc, /data-queue-delete="\$\{esc\(row\.id\)\}"\$\{canMutate \? '' : ' disabled'\}/);
  assert.match(clientSrc, /data-queue-steer/);
  assert.match(clientSrc, /data-queue-undo/);

  // Rich table stacking at 680px + live theme variables (no hard-coded palette).
  assert.match(richCss, /@media \(max-width: 680px\)/);
  assert.match(richCss, /content: attr\(data-label\);/);
  assert.ok(richCss.includes('var(--surface') && richCss.includes('var(--text') && richCss.includes('var(--accent'));
  assert.match(clientSrc, /return `<div dir="auto" class="rich-response" data-rich-output=/);
  assert.match(clientSrc, /link\.href = '\/v3\/rich\.css';/);

  // Copy states the same facts (EN + AR).
  for (const needle of ['shared by Chat, Code and Game Studio', 'inline queue tray', 'aria-expanded', 'Edit, Send now, Delete with Undo and Steer…', 'never offers Steer', '210 px', 'shall.v3.draft.*']) {
    assert.ok(sendEn.includes(needle), `send EN ${needle}`);
  }
  for (const needle of ['Chat و Code و Game Studio', 'طابور الانتظار المدمج', 'Steer…', '210 بكسل', 'shall.v3.draft.*']) {
    assert.ok(sendAr.includes(needle), `send AR ${needle}`);
  }
  assert.match(codeEn, /three experiences on ONE route/);
  assert.ok(codeEn.includes('shared composer and inline queue tray'));
  assert.ok(codeAr.includes('تلات تجارب على route واحدة'));
  assert.ok(bidiEn.includes('System, Warm light, Refined dark, Midnight, High contrast'));
  assert.ok(bidiEn.includes('75–150%') && bidiEn.includes('stack each table row into a labelled card'));
  assert.ok(bidiAr.includes('75–150%'));

  // w675 F5 fixed: rich direction is per-container text detection, not the shell switch.
  assert.ok(bidiEn.includes('detectDirection uses the first strong character'));
  assert.ok(bidiEn.includes('rather than the shell language switch'));
  assert.equal(bidiEn.includes('RTL comes from the shell language switch'), false);
  assert.ok(bidiAr.includes('detectDirection'));
  assert.equal(bidiAr.includes('والاتجاه RTL بييجي من مبدّل لغة الواجهة'), false);

  // w675 F6 fixed: exact count text; tray rows vs the Queue view's cards described separately.
  assert.ok(sendEn.includes('M includes waiting'));
  assert.ok(sendEn.includes('separate Queue view lists the same project items as cards'));
  assert.ok(sendEn.includes('does not carry the tray'));
  assert.equal(sendEn.includes('reveals the same rows as the Queue view'), false);
  assert.equal(sendEn.includes('reports running / queued / waiting counts'), false);
  assert.ok(sendAr.includes('ككروت'));
  assert.ok(sendAr.includes('مش شايلة إجراءات الصف'));
  assert.match(clientSrc, /\$\{queued \+ waiting\} queued/);
  assert.match(clientSrc, /if \(waiting > 0\) parts\.push\(`\$\{waiting\} waiting`\);/);

  assert.equal(/https?:\/\//i.test(JSON.stringify(HELP)), false, 'help source stays offline');
});

// ---------------------------------------------------------------------------
// 3. Scoped search: AND, unknown => 0, stable order/scores, no mutation.
// ---------------------------------------------------------------------------

test('AUDIT-05 scoped search is a pure restriction of the unscoped ranking (same order + score) and ANDs every filter', () => {
  const runtime = createHelpRuntime();
  const state = runtime.getLoadState();
  assert.equal(state.ok, true);
  const sourceJsonBefore = JSON.stringify(state.source);
  const docsRef = state.index.docs;
  const vocabRef = state.index.vocab;
  const docsBefore = state.index.docs.map((doc) => `${doc.articleId}:${doc.locale}`);

  const scopes = [
    { screen: 'workspaces' },
    { screen: 'remote' },
    { screen: 'settings' },
    { helpId: 'queue.edit' },
    { helpId: 'workspace.tree' },
    { articleId: 'workspace-tree' },
    { articleId: 'rich-responses' },
    { anchor: 'bidi-accessibility' },
    { anchor: 'what' },
    { screen: 'settings', helpId: 'chat.steer' },
    { screen: 'workspaces', articleId: 'workspace-tree' },
    { screen: 'settings', anchor: 'what' },
    { helpId: 'rich.response.tables', anchor: 'bidi-accessibility' },
    { screen: 'workspaces', helpId: 'rich.response.tables' },
  ];
  const queriesByLocale = {
    en: ['workspace tree drag and drop', 'theme', 'queue edit send now', 'rich table', 'steer prompt', 'composer draft', 'arabic rtl', 'pin reorder'],
    ar: ['سحب وإفلات', 'ثيم الوضع الداكن', 'طابور الانتظار', 'ردود غنية جدول', 'steer', 'الكومبوزر المشترك', 'اللغة العربية', 'ترتيب المثبتات'],
  };

  for (const locale of ['en', 'ar']) {
    for (const q of queriesByLocale[locale]) {
      const wide = runtime.search({ q, locale, limit: 50 });
      assert.equal(wide.total, wide.results.length, `${locale} "${q}" fits in one limit-50 page`);
      for (const scope of scopes) {
        const expected = expectedScopeArticleIds(scope);
        const res = runtime.search({ q, locale, limit: 50, ...scope });
        assert.deepEqual(res.scope.screen ?? null, scope.screen ?? null);
        assert.deepEqual(res.scope.helpId ?? null, scope.helpId ?? null);
        assert.deepEqual(res.scope.articleId ?? null, scope.articleId ?? null);
        assert.deepEqual(res.scope.anchor ?? null, scope.anchor ?? null);
        assert.deepEqual(res.scope.articleIds, expected, `${locale} "${q}" scope articleIds order`);
        assert.equal(res.scope.articleCount, expected.length);
        assert.equal(res.scope.invalid, false);
        assert.deepEqual(res.scope.invalidKeys, []);
        // searchHelp's own locale fallback can fire for a scoped list when the
        // requested locale has no match inside the scope (see AUDIT-FIXED F3).
        const baseline = res.locale === wide.locale ? wide : runtime.search({ q, locale: res.locale, limit: 50 });
        const strip = ({ rank: _rank, ...rest }) => rest;
        const filtered = baseline.results.filter((row) => expected.includes(row.articleId));
        assert.deepEqual(res.results.map((row) => row.articleId), filtered.map((row) => row.articleId));
        // Same score, snippet, section and rank order; only `rank` is renumbered by searchHelp for a scoped list.
        assert.deepEqual(res.results.map(strip), filtered.map(strip));
        assert.equal(res.total, filtered.length);
      }
    }
  }

  // Unknown values in ANY filter position match nothing; never widen.
  for (const key of ['screen', 'helpId', 'articleId', 'anchor']) {
    for (const locale of ['en', 'ar']) {
      const res = runtime.search({ q: 'theme', locale, [key]: '__w675_unknown__' });
      assert.equal(res.total, 0, `unknown ${key} (${locale}) -> 0`);
      assert.deepEqual(res.results, []);
      assert.deepEqual(res.scope.articleIds, []);
      assert.equal(res.scope.articleCount, 0);
    }
  }
  const unknownPlusValid = runtime.search({ q: 'theme', locale: 'en', articleId: 'workspace-tree', helpId: '__w675_unknown__' });
  assert.equal(unknownPlusValid.total, 0);
  assert.deepEqual(unknownPlusValid.scope.articleIds, []);
  const disjoint = runtime.search({ q: 'theme', locale: 'en', screen: 'workspaces', helpId: 'rich.response.tables' });
  assert.equal(disjoint.total, 0);
  assert.deepEqual(disjoint.scope.articleIds, []);
  assert.equal(runtime.search({ q: 'theme', locale: 'en', articleId: 'workspace-tree', screen: 'no-such-screen' }).scope.articleCount, 0);

  // No filter => the pure searchHelp result, byte-for-byte equal, no scope field.
  assert.equal('scope' in runtime.search({ q: 'theme', locale: 'en' }), false);
  assert.deepEqual(runtime.search({ q: 'theme', locale: 'en' }), searchHelp(HELP_INDEX, 'theme', { locale: 'en' }));

  // No mutation of the cached source/index; mutated results never leak back.
  assert.equal(JSON.stringify(state.source), sourceJsonBefore);
  assert.strictEqual(state.index.docs, docsRef);
  assert.strictEqual(state.index.vocab, vocabRef);
  assert.deepEqual(state.index.docs.map((doc) => `${doc.articleId}:${doc.locale}`), docsBefore);

  const first = runtime.search({ q: 'theme', locale: 'en', limit: 50, screen: 'workspaces' });
  const snapshot = structuredClone(first);
  first.scope.articleIds.push('__mutated__');
  first.results.length = 0;
  const again = runtime.search({ q: 'theme', locale: 'en', limit: 50, screen: 'workspaces' });
  assert.deepEqual(again, snapshot);
  assert.equal(JSON.stringify(state.source), sourceJsonBefore);
});

// ---------------------------------------------------------------------------
// 4. Context lookup: 101 entries localized, sanitized shape, no mutation.
// ---------------------------------------------------------------------------

test('AUDIT-06 context() resolves all 101 entries in EN + AR to the exact localized title/section/deepLink, uniquely and deterministically', () => {
  const runtime = createHelpRuntime();
  const state = runtime.getLoadState();
  const sourceJsonBefore = JSON.stringify(state.source);

  for (const locale of ['en', 'ar']) {
    for (const entry of HELP.interactiveEntries) {
      const article = articleById.get(entry.articleId);
      const content = article.locales[locale];
      const section = sectionOf(article, locale, entry.anchor);
      const slug = article.slug ?? article.id;
      const ctx = runtime.context({ helpId: entry.helpId, locale });
      assert.equal(ctx.schema, HELP_RUNTIME_CONTEXT_SCHEMA);
      assert.equal(ctx.readOnly, true);
      assert.equal(ctx.noAction, true);
      assert.equal(ctx.writes, false);
      assert.equal(ctx.network, false);
      assert.equal(ctx.locale, locale);
      assert.equal(ctx.fallback.used, false);
      assert.equal(ctx.total, 1, `${entry.helpId} ${locale} resolves uniquely`);
      assert.equal(ctx.limit, HELP_RUNTIME_LIMITS.maxContextMatches);
      assert.equal(ctx.returned, 1);
      assert.equal(ctx.truncated, false);
      assert.equal(ctx.scopeInvalid, false);
      assert.deepEqual(ctx.invalidScopeKeys, []);
      assert.equal(ctx.matches.length, 1);
      assert.deepEqual(ctx.matches[0], {
        helpId: entry.helpId,
        kind: entry.kind ?? null,
        contentId: entry.contentId ?? null,
        articleId: entry.articleId,
        slug,
        anchor: entry.anchor,
        title: entry.accessibleName[locale],
        articleTitle: content.title,
        section: { id: section.id, heading: section.heading ?? '', text: section.text ?? '' },
        deepLink: `${slug}#${entry.anchor}`,
        readOnly: true,
        noAction: true,
      });
      assert.equal(ctx.articles.length, 1);
      assert.deepEqual(ctx.articles[0], {
        articleId: article.id,
        slug,
        title: content.title,
        category: article.category ?? 'uncategorized',
        criticalSafety: article.criticalSafety === true,
        screens: [...(article.screens || [])],
        anchors: [...(article.anchors || [])],
      });
      assert.match(ctx.matches[0].deepLink, /^[a-z0-9-]+#[a-z0-9-]+$/, 'deepLink is a safe slug#anchor');
      assert.equal(ctx.matches[0].deepLink.includes('<') || ctx.matches[0].deepLink.includes('>'), false);
      assert.equal(/javascript:|data:/i.test(ctx.matches[0].deepLink), false);
      assert.deepEqual(ctx, runtime.context({ helpId: entry.helpId, locale }), 'deterministic');
    }
  }

  // Same deepLink in both locales; titles actually localize for every entry.
  for (const entry of HELP.interactiveEntries) {
    const en = runtime.context({ helpId: entry.helpId, locale: 'en' }).matches[0];
    const ar = runtime.context({ helpId: entry.helpId, locale: 'ar' }).matches[0];
    assert.equal(en.deepLink, ar.deepLink);
    assert.equal(ar.title, entry.accessibleName.ar);
    assert.notEqual(ar.section.heading + ar.section.text, en.section.heading + en.section.text);
  }

  // The source object was not mutated by all those lookups.
  assert.equal(JSON.stringify(state.source), sourceJsonBefore);

  // Every other filter facet is a pure restriction of the same entries list.
  for (const article of HELP.articles) {
    const expected = HELP.interactiveEntries.filter((e) => e.articleId === article.id).map((e) => e.helpId);
    const ctx = runtime.context({ articleId: article.id, locale: 'en' });
    assert.deepEqual(ctx.matches.map((row) => row.helpId), expected, `articleId ${article.id}`);
    assert.equal(ctx.total, expected.length);
  }
  for (const anchor of new Set(HELP.interactiveEntries.map((entry) => entry.anchor))) {
    const expected = HELP.interactiveEntries.filter((entry) => entry.anchor === anchor).map((entry) => entry.helpId);
    const ctx = runtime.context({ anchor, locale: 'en' });
    assert.deepEqual(ctx.matches.map((row) => row.helpId), expected, `anchor ${anchor}`);
  }
  const screens = [...new Set(HELP.articles.flatMap((article) => article.screens || []))];
  assert.equal(screens.length, 27);
  for (const screen of screens) {
    const expected = HELP.interactiveEntries.filter((entry) => articleById.get(entry.articleId).screens.includes(screen)).map((entry) => entry.helpId);
    const ctx = runtime.context({ screen, locale: 'en' });
    assert.deepEqual(ctx.matches.map((row) => row.helpId), expected, `screen ${screen}`);
    assert.equal(ctx.total, expected.length);
  }

  // AND across facets; unknown and empty match nothing.
  assert.deepEqual(runtime.context({ screen: 'queue', helpId: 'chat.steer' }).matches.map((row) => row.helpId), ['chat.steer']);
  assert.equal(runtime.context({ screen: 'settings', articleId: 'workspace-tree' }).total, 0);
  assert.equal(runtime.context({ articleId: 'workspace-tree', anchor: 'bidi-accessibility' }).total, 0);
  for (const key of ['screen', 'helpId', 'articleId', 'anchor']) {
    const ctx = runtime.context({ [key]: '__w675_unknown__' });
    assert.equal(ctx.total, 0, `context unknown ${key} -> 0`);
    assert.deepEqual(ctx.matches, []);
    assert.deepEqual(ctx.articles, []);
  }
  const empty = runtime.context({});
  assert.equal(empty.total, 0);
  assert.equal(empty.returned, 0);
  assert.equal(empty.limit, 50);
  assert.equal(empty.truncated, false);
  assert.equal(empty.scopeInvalid, false);
  assert.deepEqual(empty.matches, []);
  assert.deepEqual(empty.articles, []);
  assert.deepEqual(empty.filter, { screen: null, helpId: null, articleId: null, anchor: null });

  // Locale: omitted = default en; unsupported = explicit fallback (never silent).
  const omitted = runtime.context({ helpId: 'chat.steer' });
  assert.equal(omitted.requestedLocale, 'en');
  assert.equal(omitted.locale, 'en');
  assert.equal(omitted.fallback.used, false);
  const fr = runtime.context({ helpId: 'chat.steer', locale: 'fr' });
  assert.equal(fr.requestedLocale, 'fr');
  assert.equal(fr.locale, 'en');
  assert.equal(fr.defaultLocale, 'en');
  assert.equal(fr.fallback.used, true);
  assert.equal(fr.fallback.reason, 'unsupported-locale');
  assert.equal(fr.fallback.resultLocale, 'en');
  assert.equal(fr.matches[0].title, HELP.interactiveEntries.find((e) => e.helpId === 'chat.steer').accessibleName.en);

  // Scope inputs are trimmed + bounded to 200 chars (echoed in JSON only).
  const trimmed = runtime.context({ helpId: ' chat.steer ' });
  assert.equal(trimmed.total, 1);
  assert.equal(trimmed.filter.helpId, 'chat.steer');
  const longCtx = runtime.context({ screen: 'x'.repeat(300) });
  assert.equal(longCtx.filter.screen.length, HELP_RUNTIME_LIMITS.maxScopeChars);
  assert.equal(longCtx.total, 0);
  const longSearch = runtime.search({ q: 'theme', locale: 'en', screen: 'x'.repeat(300) });
  assert.equal(longSearch.scope.screen.length, HELP_RUNTIME_LIMITS.maxScopeChars);
  assert.equal(longSearch.total, 0);
  assert.equal(runtime.context({ screen: '../../etc/passwd' }).total, 0);
  assert.equal(runtime.context({ articleId: '../../etc/passwd' }).total, 0);

  // Mutating returned nested objects never leaks into the cached source.
  const ctx = runtime.context({ helpId: 'chat.steer', locale: 'en' });
  const saved = structuredClone(ctx);
  ctx.matches[0].section.heading = 'MUTATED';
  ctx.matches[0].title = 'MUTATED';
  ctx.matches[0].section.text = '';
  ctx.articles[0].screens.push('MUTATED');
  ctx.articles[0].anchors.length = 0;
  assert.deepEqual(runtime.context({ helpId: 'chat.steer', locale: 'en' }), saved);
  assert.equal(JSON.stringify(state.source), sourceJsonBefore);
});

// ---------------------------------------------------------------------------
// 5. HTTP surface (in-process only): GET-only, same runtime, no-store.
// ---------------------------------------------------------------------------

test('AUDIT-07 HTTP /api/v1/help/search scoping and /api/v1/help/context stay read-only GET on the same runtime', async () => {
  const runtime = createHelpRuntime();
  const app = new Hono();
  registerHelpRoutes(app, runtime);

  const searchRes = await app.request('http://localhost/api/v1/help/search?q=theme&locale=en&screen=workspaces');
  assert.equal(searchRes.status, 200);
  assert.equal(searchRes.headers.get('cache-control'), 'no-store');
  const scoped = await searchRes.json();
  assert.deepEqual(scoped.scope.articleIds, expectedScopeArticleIds({ screen: 'workspaces' }));
  assert.ok(scoped.results.every((row) => scoped.scope.articleIds.includes(row.articleId)));
  assert.equal(scoped.meta.reviewed, false);

  const ctxRes = await app.request('http://localhost/api/v1/help/context?helpId=workspace.tree&locale=ar');
  assert.equal(ctxRes.status, 200);
  assert.equal(ctxRes.headers.get('content-type')?.includes('application/json'), true);
  const ctx = await ctxRes.json();
  assert.equal(ctx.schema, HELP_RUNTIME_CONTEXT_SCHEMA);
  assert.equal(ctx.locale, 'ar');
  assert.equal(ctx.total, 1);
  const entry = HELP.interactiveEntries.find((row) => row.helpId === 'workspace.tree');
  assert.equal(ctx.matches[0].title, entry.accessibleName.ar);
  assert.equal(ctx.matches[0].articleId, entry.articleId);
  assert.equal(ctx.meta.reviewed, false);
  assert.equal(ctx.meta.pendingReview, 18);
  assert.deepEqual(ctx, { ...runtime.context({ helpId: 'workspace.tree', locale: 'ar' }), meta: runtime.meta() });

  // w675 F1 fixed: the HTTP context route forwards limit and reports truthful totals.
  const limitedRes = await app.request('http://localhost/api/v1/help/context?screen=settings&locale=en&limit=2');
  assert.equal(limitedRes.status, 200);
  const limited = await limitedRes.json();
  assert.equal(limited.total, 33);
  assert.equal(limited.returned, 2);
  assert.equal(limited.limit, 2);
  assert.equal(limited.truncated, true);
  assert.equal(limited.matches.length, 2);

  // w675 F2 fixed: an empty HTTP scope value fails closed (scope.invalid) instead of widening.
  const blankRes = await app.request('http://localhost/api/v1/help/search?q=theme&locale=en&screen=');
  assert.equal(blankRes.status, 200);
  const blank = await blankRes.json();
  assert.equal(blank.total, 0);
  assert.equal(blank.scope.invalid, true);
  assert.deepEqual(blank.scope.invalidKeys, ['screen']);

  const emptyRes = await app.request('http://localhost/api/v1/help/context');
  assert.equal(emptyRes.status, 200);
  assert.equal((await emptyRes.json()).total, 0);
  const unknownRes = await app.request('http://localhost/api/v1/help/context?helpId=__w675_unknown__');
  assert.equal((await unknownRes.json()).total, 0);
  const conflictRes = await app.request('http://localhost/api/v1/help/context?helpId=chat.steer&articleId=workspace-tree');
  assert.equal((await conflictRes.json()).total, 0);
  const scopedUnknown = await app.request('http://localhost/api/v1/help/search?q=theme&locale=en&screen=__w675_unknown__');
  assert.equal((await scopedUnknown.json()).total, 0);

  for (const path of ['/api/v1/help/context?helpId=chat.steer', '/api/v1/help/search?q=theme']) {
    const post = await app.request(`http://localhost${path}`, { method: 'POST' });
    assert.equal(post.status, 404, `POST ${path} is not registered`);
    const put = await app.request(`http://localhost${path}`, { method: 'PUT' });
    assert.equal(put.status, 404, `PUT ${path} is not registered`);
  }

  const index = await (await app.request('http://localhost/api/v1/help')).json();
  assert.equal(index.readOnly, true);
  assert.equal(index.noAction, true);
  assert.ok(index.routes.some((route) => route.method === 'GET' && route.path.startsWith('/api/v1/help/context') && route.path.includes('locale=&limit=')));
  assert.ok(index.routes.some((route) => route.path.startsWith('/api/v1/help/search') && route.path.includes('screen=&helpId=&articleId=&anchor=')));
  assert.equal(index.routes.some((route) => route.path.startsWith('/api/v1/help/context') && route.method !== 'GET'), false);
});

// ---------------------------------------------------------------------------
// 6. Bundle parity: fresh in-memory build matches the runtime + pinned digest.
// ---------------------------------------------------------------------------

test('AUDIT-08 buildHelpBundle(source) + runtime bundle digest match the pinned w675-fixed values and stay unreviewed', () => {
  const bundle = buildHelpBundle(HELP);
  const exportDigest = computeHelpBundleExportDigest(bundle);
  assert.equal(exportDigest, 'e81e1572103cfed2d8762ee0017c6061d6d24125e1cc584931bb4da7dca0369f');
  assert.equal(bundle.manifest.exportDigest, exportDigest);
  assert.equal(bundle.manifest.sourceHash, 'd6a558770c9cfb938c91cb6249436e29933f7ad33469ec823da8b3a21297f204');
  assert.equal(bundle.manifest.sourceHash, helpSourceHash(HELP));
  assert.equal(bundle.review?.reviewed ?? false, false);
  assert.equal(bundle.coverage?.ok, false);

  const runtime = createHelpRuntime();
  const status = runtime.getStatus();
  assert.equal(status.bundle.exportDigest, exportDigest);
  assert.equal(status.bundle.sourceHash, bundle.manifest.sourceHash);
  assert.equal(status.generatedBundleHash, exportDigest);
  assert.equal(status.meta?.generatedBundleHash ?? runtime.meta().generatedBundleHash, exportDigest);
  assert.equal(status.bundle.contentStats.articlesPerLocale.en, 30);
  assert.equal(status.bundle.contentStats.articlesPerLocale.ar, 30);
  assert.equal(status.bundle.contentStats.errorCodes, 72);
  assert.equal(status.bundle.contentStats.flags, 20);
  assert.equal(status.source.version, '1.4.6');
  assert.equal(status.source.updatedAt, '2026-12-23');
  assert.equal(status.source.origin, 'module-relative-repo-file');
});

// ---------------------------------------------------------------------------
// 7. Former LOW findings — retested against the w667 top-up c4f8a668 (all fixed).
// ---------------------------------------------------------------------------

test('AUDIT-FIXED F1: context limit is enforced (default & max 50), clamps 1..50 and reports truthful total/returned/truncated', () => {
  assert.equal(HELP_RUNTIME_LIMITS.maxContextMatches, 50);
  const runtime = createHelpRuntime();

  const full = runtime.context({ screen: 'settings', locale: 'en' });
  assert.equal(full.limit, 50);
  assert.equal(full.total, 33);
  assert.equal(full.returned, 33);
  assert.equal(full.truncated, false);
  assert.equal(full.matches.length, 33);

  const page = runtime.context({ screen: 'settings', locale: 'en', limit: 5 });
  assert.equal(page.limit, 5);
  assert.equal(page.total, 33, 'total is the full count, not the page size');
  assert.equal(page.returned, 5);
  assert.equal(page.truncated, true);
  assert.equal(page.matches.length, 5);
  assert.deepEqual(page.matches, full.matches.slice(0, 5));
  assert.deepEqual(page.articles, full.articles, 'scope-level article metadata is not paged');

  const capped = runtime.context({ screen: 'settings', locale: 'en', limit: 999 });
  assert.equal(capped.limit, 50, 'limit clamps to maxContextMatches');
  assert.equal(capped.returned, 33);
  assert.equal(capped.truncated, false);
  const zero = runtime.context({ screen: 'settings', locale: 'en', limit: 0 });
  assert.equal(zero.limit, 1, 'limit clamps to at least 1');
  assert.equal(zero.returned, 1);
  assert.equal(zero.truncated, true);
  const junk = runtime.context({ screen: 'settings', locale: 'en', limit: 'not-a-number' });
  assert.equal(junk.limit, 50, 'non-numeric limit falls back to the default (max)');
  assert.equal(junk.returned, 33);

  // Proof at scale: an isolated temp source copy with 60 extra synthetic entries
  // reports total 65 but returns only the enforced page (default 50).
  const clone = structuredClone(HELP);
  const template = clone.interactiveEntries.find((entry) => entry.helpId === 'workspace.tree');
  for (let n = 0; n < 60; n += 1) clone.interactiveEntries.push({ ...template, helpId: `audit.extra.${n}` });
  const dir = mkdtempSync(join(tmpdir(), 'w675-ux-help-cap-'));
  try {
    const file = join(dir, 'shall-help.v1.json');
    writeFileSync(file, JSON.stringify(clone));
    const big = createHelpRuntime({ sourcePath: file });
    assert.equal(big.getStatus().limits.maxContextMatches, 50);
    const all65 = big.context({ articleId: 'workspace-tree', locale: 'en' });
    assert.equal(all65.total, 65, 'total reports the full match count');
    assert.equal(all65.limit, 50);
    assert.equal(all65.returned, 50);
    assert.equal(all65.truncated, true);
    assert.equal(all65.matches.length, 50, 'matches is the enforced page');
    assert.equal(all65.matches[0].helpId, 'workspace.tree');
    assert.equal(all65.matches.some((row) => row.helpId === 'audit.extra.59'), false);
    assert.equal(all65.articles.length, 1, 'the scope article list is not paged');

    const small = big.context({ articleId: 'workspace-tree', locale: 'en', limit: 7 });
    assert.equal(small.total, 65);
    assert.equal(small.limit, 7);
    assert.equal(small.returned, 7);
    assert.equal(small.truncated, true);
    assert.equal(small.matches.length, 7);
    assert.deepEqual(small.matches, all65.matches.slice(0, 7));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AUDIT-FIXED F2: blank/whitespace/non-string/array scope fails closed in search AND context — never unscoped widening', () => {
  const runtime = createHelpRuntime();
  const unscoped = runtime.search({ q: 'theme', locale: 'en' });
  assert.ok(unscoped.total > 20, 'sanity: the unscoped corpus has many theme hits');

  const invalidValues = ['   ', '\t', '', ['workspaces'], ['settings'], { screen: 'settings' }, 123, true, false, null];
  for (const value of invalidValues) {
    for (const key of ['screen', 'helpId', 'articleId', 'anchor']) {
      const q = runtime.search({ q: 'theme', locale: 'en', [key]: value });
      assert.equal(q.total, 0, `search ${key}=${JSON.stringify(value)} total`);
      assert.deepEqual(q.results, []);
      assert.equal(q.scope.invalid, true);
      assert.deepEqual(q.scope.invalidKeys, [key]);
      assert.deepEqual(q.scope.articleIds, []);
      assert.equal(q.scope.articleCount, 0);

      const c = runtime.context({ [key]: value, locale: 'en' });
      assert.equal(c.total, 0);
      assert.deepEqual(c.matches, []);
      assert.equal(c.scopeInvalid, true);
      assert.deepEqual(c.invalidScopeKeys, [key]);
    }
  }

  // Valid + invalid key: the whole request fails closed (AND with an invalid filter is invalid).
  const mixed = runtime.search({ q: 'theme', locale: 'en', screen: 'workspaces', helpId: '   ' });
  assert.equal(mixed.total, 0);
  assert.equal(mixed.scope.invalid, true);
  assert.deepEqual(mixed.scope.invalidKeys, ['helpId']);
  const mixedCtx = runtime.context({ screen: 'workspaces', helpId: '   ', locale: 'en' });
  assert.equal(mixedCtx.total, 0);
  assert.equal(mixedCtx.scopeInvalid, true);

  // Only absent (undefined) is the unscoped case for search; context still never widens.
  const absent = runtime.search({ q: 'theme', locale: 'en', screen: undefined });
  assert.equal('scope' in absent, false);
  assert.equal(absent.total, unscoped.total);
  assert.equal(runtime.context({ screen: undefined }).total, 0);

  // A valid but unknown string still returns zero WITHOUT being "invalid".
  const unknown = runtime.search({ q: 'theme', locale: 'en', screen: '__w675_unknown__' });
  assert.equal(unknown.total, 0);
  assert.equal(unknown.scope.invalid, false);
  assert.deepEqual(unknown.scope.invalidKeys, []);
  assert.deepEqual(unknown.scope.articleIds, []);
});

test('AUDIT-FIXED F3: scoped locale fallback is conditional and explicit — requested-locale hits first, same scope, localeFallback:false disables it', () => {
  const runtime = createHelpRuntime();

  // Requested-locale scoped hit: no fallback (ar query, ar result inside the scope).
  const native = runtime.search({ q: 'الطابور', locale: 'ar', helpId: 'queue.edit', limit: 50 });
  assert.equal(native.locale, 'ar');
  assert.equal(native.fallback.used, false);
  assert.ok(native.total > 0);
  assert.ok(native.results.every((row) => native.scope.articleIds.includes(row.articleId)));

  // Zero requested-locale scoped hits: explicit fallback to the fallback locale,
  // still inside the SAME scope; it is not a fallback to the unscoped corpus.
  const scoped = runtime.search({ q: 'steer', locale: 'ar', limit: 50, helpId: 'queue.edit' });
  assert.equal(scoped.locale, 'en');
  assert.equal(scoped.fallback.used, true);
  assert.equal(scoped.fallback.reason, 'no-results');
  assert.equal(scoped.fallback.requestedLocale, 'ar');
  assert.equal(scoped.fallback.resultLocale, 'en');
  assert.deepEqual(scoped.results.map((row) => row.articleId), ['queue-actions']);
  assert.deepEqual(scoped.scope.articleIds, ['queue-actions']);
  assert.ok(scoped.results.every((row) => scoped.scope.articleIds.includes(row.articleId)));

  // Opt-out: no fallback, zero results, still in the requested locale.
  const noFallback = runtime.search({ q: 'steer', locale: 'ar', limit: 50, helpId: 'queue.edit', localeFallback: false });
  assert.equal(noFallback.total, 0);
  assert.equal(noFallback.fallback.used, false);
  assert.equal(noFallback.locale, 'ar');

  // Within the RETURNED locale (en), the scoped list equals the unscoped list restricted to the scope.
  const baseline = runtime.search({ q: 'steer', locale: 'en', limit: 50 });
  assert.deepEqual(scoped.results.map((row) => row.articleId), baseline.results.filter((row) => row.articleId === 'queue-actions').map((row) => row.articleId));

  // Unknown locale fallback is still explicit (unsupported-locale) and stays scoped.
  const unsupported = runtime.search({ q: 'theme', locale: 'fr', screen: 'workspaces' });
  assert.equal(unsupported.locale, 'en');
  assert.equal(unsupported.fallback.used, true);
  assert.equal(unsupported.fallback.reason, 'unsupported-locale');
  assert.ok(unsupported.results.every((row) => unsupported.scope.articleIds.includes(row.articleId)));
});
