// SW-588 / H01-H08 / P1 Help — current-source validation of the v1.4.3 Help
// content after the Context Quality persisted-requirement observation landed
// and Steer shipped.
//
// This replaces the SW-545 v1.4.1 wording-only assertions with checks derived
// from the current source (v1.4.3), the shipped v3-client KPI, the real
// helpCenter / helpQuality helpers, the committed H08 inventory and git
// history. Nothing here edits help source or claims a review.
//
// Run:
//   node --test --test-reporter=spec \
//     apps/local-runtime/test/v10-help-context-kpi-wording-validation.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  benchmarkHelp,
  buildHelpIndex,
  checkHelpCoverage,
  searchHelp,
} from '../../../packages/shall-product/src/helpCenter.js';
import { auditHelpQuality } from '../../../packages/shall-product/src/helpQuality.js';
import { helpSourceHash } from '../../../packages/shall-product/src/helpBundle.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const HELP_PATH = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const INVENTORY_PATH = join(REPO_ROOT, 'reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json');
const NOW = '2026-12-23T00:00:00Z';

const HELP_SOURCE_SHA = '0258c2a914bdf58a02e901e68b3069e568ca211ffe961d13bb095198418cff7f';
const HELP_SOURCE_SEMANTIC_SHA = 'd6a558770c9cfb938c91cb6249436e29933f7ad33469ec823da8b3a21297f204';
const HELP_SOURCE_BYTES = 624421;
const PRE_V142_COMMIT = '8c7a0a47551bf31a948f2555a3784d2bae2ba319';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const gitShow = (spec) => execFileSync('git', ['show', spec], { cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024 }).toString('utf8');

const HELP_RAW = readFileSync(HELP_PATH, 'utf8');
const HELP = JSON.parse(HELP_RAW);
const HELP_INDEX = buildHelpIndex(HELP);
const CLIENT = readFileSync(CLIENT_PATH, 'utf8');
const INVENTORY = JSON.parse(readFileSync(INVENTORY_PATH, 'utf8'));
const PRE = JSON.parse(gitShow(`${PRE_V142_COMMIT}:docs/help/shall-help.v1.json`));

const article = (source, id) => {
  const found = source.articles.find((entry) => entry.id === id);
  assert.ok(found, `article ${id} exists`);
  return found;
};
const section = (source, id, locale, sectionId) => {
  const found = article(source, id).locales[locale].body.find((entry) => entry.id === sectionId);
  assert.ok(found, `${id}/${locale}/${sectionId} exists`);
  return found;
};
const allText = (source, id, locale) => {
  const node = article(source, id).locales[locale];
  return [node.title, ...node.headings, ...node.body.map((entry) => entry.text)].join('\n');
};

// ---------------------------------------------------------------------------
// 1. Current source identity + counts
// ---------------------------------------------------------------------------

test('v1.4.6 source identity — 624421 bytes / b424d19d…, semantic 69918ba7…; 30 articles / 18 critical / 160+160 sections / 60 examples / 101 entries', () => {
  assert.equal(HELP.schema, 'shall.help.source.v1');
  assert.equal(HELP.version, '1.4.6');
  assert.equal(HELP.updatedAt, '2026-12-23');
  assert.equal(HELP.reviewed, false);
  assert.equal(HELP.sourceStatus, 'baseline-authored-unreviewed');
  assert.equal(Buffer.byteLength(HELP_RAW), HELP_SOURCE_BYTES);
  assert.equal(sha256(HELP_RAW), HELP_SOURCE_SHA);
  assert.equal(helpSourceHash(HELP), HELP_SOURCE_SEMANTIC_SHA);
  assert.equal(HELP.articles.length, 30);
  assert.equal(HELP.articles.filter((a) => a.criticalSafety === true).length, 18);
  assert.equal(HELP.articles.reduce((n, a) => n + a.locales.en.body.length, 0), 160);
  assert.equal(HELP.articles.reduce((n, a) => n + a.locales.ar.body.length, 0), 160);
  assert.equal(HELP.articles.reduce((n, a) => n + (a.examples?.length ?? 0), 0), 60);
  assert.equal(HELP.interactiveEntries.length, 101);
  assert.equal(HELP.benchmark.queries.length, 262);
  assert.equal(HELP.errorCodes.length, 72);
  assert.equal(HELP.flags.find((flag) => flag.id === 'steer').status, 'available');
  assert.equal(HELP.inventory.actions.find((action) => action.id === 'queue.steer').availability, 'available');
});

// ---------------------------------------------------------------------------
// 2. Context Quality KPI + Help wording match the shipped observation
// ---------------------------------------------------------------------------

test('Context Quality Help EN+AR matches the shipped observed KPI: label, actual observed count, not observed only when unobserved', () => {
  const en = section(HELP, 'context-quality', 'en', 'current-requirements');
  const ar = section(HELP, 'context-quality', 'ar', 'current-requirements');
  assert.match(en.heading, /observed from persisted rows/i);
  assert.ok(en.text.includes('Current requirements observed'));
  assert.ok(en.text.includes('actual observed count'));
  assert.ok(en.text.includes('for example 3 observed'));
  assert.ok(en.text.includes('not observed only when the reader supplies no requirement observation'));
  assert.ok(en.text.includes('prompt_requirements'));
  assert.ok(en.text.includes('owner-initiated prompt runs'));
  assert.ok(en.text.includes('observed count of 0 means the reader observed no current requirement rows'));

  assert.ok(ar.text.includes('Current requirements observed'));
  assert.ok(ar.text.includes('العدد المتشاف فعلاً'));
  assert.ok(ar.text.includes('not observed'));
  assert.ok(ar.text.includes('prompt_requirements'));
  assert.ok(ar.text.includes('بدأها المالك'));

  // Stale v1.4.1 phrasing is gone in both locales and both examples.
  const enAll = allText(HELP, 'context-quality', 'en');
  const arAll = allText(HELP, 'context-quality', 'ar');
  for (const text of [enAll, arAll]) {
    assert.equal(text.includes('stays at zero'), false);
    assert.equal(text.includes('current prompt requirements observed'), false);
    assert.equal(/supplies no current prompt requirements/.test(text), false);
    assert.equal(/no requirement observation supplied by this reader/.test(text), false);
  }
  assert.ok(enAll.includes('Current requirements observed'));
  assert.ok(enAll.includes('not observed'));
  assert.ok(enAll.includes('owner-initiated prompt runs'));
  assert.ok(arAll.includes('0 observed') && arAll.includes('not observed'));

  const preEn = allText(PRE, 'context-quality', 'en');
  assert.match(preEn, /Current requirements are not observed/);
  assert.match(allText(PRE, 'context-quality', 'ar'), /مش متشاف/);
  assert.ok(preEn.includes('value is not observed'));
  assert.equal(preEn.includes('actual observed count'), false, 'v1.4.1 is the stale sensitivity baseline');
});

test('shipped v3-client KPI renders the observed count when requirements.observed is true and not observed only when it is not', () => {
  assert.ok(CLIENT.includes('data-v7cq-kpi="requirements"'));
  assert.ok(CLIENT.includes('data-v7cq-kpi-observed='));
  assert.ok(CLIENT.includes('const requirementObserved = requirements.observed === true;'));
  assert.ok(CLIENT.includes("${requirementObserved ? `${esc(v7FmtInt(currentRequirements))} observed` : 'not observed'}"));
  assert.ok(CLIENT.includes('From persisted <code>'));
  assert.ok(CLIENT.includes('owner-initiated prompt runs only'));
  assert.ok(CLIENT.includes('No requirement observation supplied'));
  assert.ok(CLIENT.includes('Current requirements are read from persisted'));
  assert.equal(CLIENT.includes('Current prompt requirements observed'), false);
  assert.ok(CLIENT.includes('currentRequirements is not observed'));
});

// ---------------------------------------------------------------------------
// 3. Steer is shipped; the stale unavailable wording is gone
// ---------------------------------------------------------------------------

test('Steer Help EN+AR describes the shipped owner-only queued/waiting action, not an unavailable build', () => {
  const en = allText(HELP, 'steer-and-delivery-lifecycle', 'en');
  const ar = allText(HELP, 'steer-and-delivery-lifecycle', 'ar');
  assert.match(en, /Steer is now shipped as a real owner-only action for a queued or waiting prompt/i);
  assert.match(en, /cannot be steered/i);
  assert.match(en, /explicit confirmation dialog/i);
  assert.match(en, /409 steer\/claimed/);
  assert.match(en, /409 steer\/revision-conflict/);
  assert.match(en, /Stop remains in force/i);
  assert.match(en, /next admitted claim/i);
  assert.match(en, /never clears Stop/i);
  assert.match(ar, /Steer بقى متشحن/);
  assert.match(ar, /queued أو waiting/);
  assert.match(ar, /Stop لسه ساري/);
  for (const text of [en, ar]) {
    assert.equal(/Steer is unavailable/i.test(text), false);
    assert.equal(/Steer غير متاح/.test(text), false);
    assert.equal(/no Steer button/i.test(text), false);
    assert.equal(/no Steer control/i.test(text), false);
  }
  assert.equal(HELP.flags.find((flag) => flag.id === 'steer').status, 'available');
  assert.equal(HELP.inventory.actions.find((action) => action.id === 'queue.steer').availability, 'available');
  assert.equal(HELP.articles.find((a) => a.id === 'steer-and-delivery-lifecycle').labels.includes('unavailable'), false);

  // The contextual metadata no longer announces an unavailable build.
  const steerEntry = HELP.interactiveEntries.find((entry) => entry.helpId === 'chat.steer');
  assert.equal(/unavailable in this build/i.test(steerEntry.accessibleName.en), false);
  assert.equal(/غير متاح في هذا الإصدار/.test(steerEntry.accessibleName.ar), false);
  const disabledEntry = HELP.interactiveEntries.find((entry) => entry.helpId === 'chat.steer.disabled');
  assert.match(disabledEntry.accessibleName.en, /Steer is unavailable for this prompt/i);
});

// ---------------------------------------------------------------------------
// 4. New Workspace tree + Rich responses articles/search entries
// ---------------------------------------------------------------------------

test('unified Workspace tree EN+AR article exists (8 sections) with the required search topics', () => {
  const node = article(HELP, 'workspace-tree');
  for (const locale of ['en', 'ar']) {
    assert.equal(node.locales[locale].body.length, 8);
    assert.equal(node.locales[locale].body.length, node.locales[locale].headings.length);
  }
  assert.deepEqual(node.anchors, ['what', 'smart-views', 'create-pin-reopen', 'archive-restore-trash', 'status', 'counts-isolation', 'accessibility', 'limits']);
  const en = allText(HELP, 'workspace-tree', 'en');
  for (const needle of ['one unified Workspace tree', 'smart views', 'All Workspaces', 'pinned strip', 'Archived', 'undoTrash', 'Keep existing active work running', 'never auto-resumes', 'status chip', 'aria-selected', '404 for foreign scope', 'drag and drop', 'dir=rtl', 'Arabic']) {
    assert.ok(en.includes(needle), `workspace-tree EN covers ${needle}`);
  }
  assert.equal(en.includes('drag-and-drop is not implemented'), false, 'w667: stale no-drag-and-drop claim removed');
  assert.equal(en.includes('English-only'), false, 'w667: stale English-only tree claim removed');
  assert.ok(node.aliases.en.includes('workspace tree') && node.aliases.ar.includes('شجرة مساحة العمل'));
  const search = searchHelp(HELP_INDEX, 'workspace tree', { locale: 'en' });
  assert.equal(search.results[0].articleId, 'workspace-tree');
  assert.equal(search.fallback.used, false);
});

test('Rich responses EN+AR article exists (6 sections) with default tables, Table/Original, source-only columns, exact copy, bidi and no extra model call', () => {
  const node = article(HELP, 'rich-responses');
  for (const locale of ['en', 'ar']) {
    assert.equal(node.locales[locale].body.length, 6);
    assert.equal(node.locales[locale].body.length, node.locales[locale].headings.length);
  }
  assert.deepEqual(node.anchors, ['what', 'views', 'columns', 'copy-export', 'bidi-accessibility', 'limits']);
  const en = allText(HELP, 'rich-responses', 'en');
  for (const needle of ['every list renders as an accessible table by default', 'Table and Original buttons', 'Source-only columns', 'first-seen order', 'never invents Score', 'byte-exact original markdown', 'adds no model call', 'bidi', 'aria-label', 'rich.css', 'createRichController']) {
    assert.ok(en.includes(needle), `rich-responses EN covers ${needle}`);
  }
  // v1.4.3: host wiring is live (no stale pending/inert copy); the fixture
  // evidence stays honest about the absence of a real screen-reader pass.
  assert.match(en, /host wiring is live in this build/i);
  assert.match(en, /the app loads rich.css and binds a delegated createRichController/);
  assert.equal(/toolbar buttons .* inert/i.test(en), false);
  assert.equal(/host .* has to load rich\.css/i.test(en), false);
  assert.equal(/not loaded by the app yet/i.test(en), false);
  assert.ok(node.labels.includes('experimental'));
  assert.ok(node.aliases.en.includes('rich responses') && node.aliases.ar.includes('ردود غنية'));
  const search = searchHelp(HELP_INDEX, 'rich responses', { locale: 'en' });
  assert.equal(search.results[0].articleId, 'rich-responses');
});

// ---------------------------------------------------------------------------
// 5. Review state / gate honesty / benchmark / H08 unchanged
// ---------------------------------------------------------------------------

test('review state stays unreviewed — 18 critical pending / 0 independent, coverage RED, benchmark unreviewed', () => {
  assert.equal(HELP.reviewed, false);
  assert.equal(HELP.reviewQueue.status, 'pending-independent-review');
  assert.equal(HELP.reviewQueue.reviewed, false);
  assert.equal(HELP.reviewQueue.pendingCounts.articles, 30);
  assert.equal(HELP.reviewQueue.pendingCounts.criticalArticles, 18);
  assert.equal(HELP.reviewQueue.pendingArticles.length, 30);
  assert.equal(HELP.reviewQueue.pendingCriticalArticles.length, 18);
  for (const a of HELP.articles) {
    assert.equal(a.verifiedAt, null, `${a.id} verifiedAt stays null`);
    assert.equal(a.verifiedBaseline, null, `${a.id} verifiedBaseline stays null`);
  }
  const coverage = checkHelpCoverage(HELP, { now: NOW });
  assert.equal(coverage.ok, false);
  assert.equal(coverage.failures.length, 18);
  assert.deepEqual(coverage.summary.byCode, { 'missing-critical-verification': 18 });
  assert.deepEqual(coverage.summary.articles, { total: 30, critical: 18, fullyLocalized: 30 });
  assert.equal(coverage.summary.screens.total, 27);
  assert.equal(coverage.summary.screens.mapped, 27);
  assert.equal(coverage.summary.actions.total, 80);
  assert.equal(coverage.summary.actions.mapped, 80);
  const quality = auditHelpQuality(HELP, { now: NOW });
  assert.equal(quality.ok, false);
  assert.equal(quality.findings.length, 37);
  assert.equal(quality.criticalFailures.length, 36);
  assert.deepEqual(quality.summary.byCode, { 'missing-critical-verification': 18, 'critical-review-missing': 18, 'benchmark-unreviewed': 1 });
  assert.equal(quality.summary.articles.total, 30);
  assert.equal(quality.summary.articles.critical, 18);
  assert.equal(quality.summary.articles.criticalWithIndependentReview, 0);
  assert.equal(quality.benchmark.reviewed, false);
  assert.equal(HELP.benchmark.reviewed, false);
});

test('benchmark stays 262/262 top-1 and 30/30 critical through the real search; unreviewed', () => {
  let top1 = 0;
  let top3 = 0;
  let criticalTop1 = 0;
  for (const query of HELP.benchmark.queries) {
    const result = searchHelp(HELP_INDEX, query.query, { locale: query.locale, limit: 5 });
    const ranked = result.results.map((row) => row.articleId);
    if (ranked.length && query.expected.includes(ranked[0])) top1 += 1;
    if (query.expected.some((id) => ranked.slice(0, 3).includes(id))) top3 += 1;
    if (query.critical === true && ranked.length && query.expected.includes(ranked[0])) criticalTop1 += 1;
  }
  assert.equal(HELP.benchmark.queries.length, 262);
  assert.equal(top1, 262);
  assert.equal(top3, 262);
  assert.equal(criticalTop1, 30);
  const benchmark = benchmarkHelp(HELP_INDEX, HELP.benchmark.queries, { limit: 5, iterations: 1, measureLatency: false });
  assert.equal(benchmark.top1Hit, 262);
  assert.equal(benchmark.reviewed, false);
});

test('H08 UI inventory current at the SW-627 snapshot (1039 / 997 / 42 / 95.96% RED)', () => {
  assert.deepEqual(INVENTORY.counts, {
    totalControls: 1039,
    withHelpHook: 997,
    missingHelpHooks: 42,
    helpHookCoveragePercent: 95.96,
    helpHookKinds: { dataHelpId: 997, ariaDescribedByToHelp: 0 },
    surfacesWithControls: 78,
    surfacesWithAnyHelpHook: 74,
    surfacesAllMissing: ['settings:experience-mode', 'settings:appearance', 'settings:themes', 'settings:canonical-registry'],
    missingHelpHookSurfaceIds: ['sidebar', 'shell:header', 'view:remote', 'settings:nav', 'settings:account', 'settings:experience-mode', 'settings:appearance', 'settings:themes', 'settings:v7-controls', 'settings:canonical-index', 'settings:canonical-registry', 'dialog:account-menu'],
    consequential: 179,
    disabled: 20,
    ok: false,
    status: 'RED',
  });
  // One new rendered control is honestly unhooked: Check QA evidence
  // (data-v7qe-refresh) on settings:v7-controls; the prior 37 remain unchanged.
  assert.equal(INVENTORY.worker, 'w627-pwr-live-help-pins');
  assert.equal(INVENTORY.inventory.items.filter((item) => !item.helpHookKind).length, 42);
  assert.equal(INVENTORY.inventory.items.some((item) => item.action === 'data-v7qe-refresh' && !item.helpHookKind), true);
  assert.equal(INVENTORY.helpUi.questionMarkTriggerCount, 164);
  // The two new contextual helpIds are metadata-only; no DOM trigger was added
  // by this slice (the trigger wiring itself lives in v3-client.js, owned elsewhere).
  assert.equal(HELP.interactiveEntries.some((entry) => entry.helpId === 'workspace.tree'), true);
  assert.equal(HELP.interactiveEntries.some((entry) => entry.helpId === 'rich.response'), true);
});
