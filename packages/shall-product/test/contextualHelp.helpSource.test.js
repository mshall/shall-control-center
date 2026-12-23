// V10 H04/H08 — contextualHelp <-> merged help-source anchor integration.
//
// The pure contextualHelp module keeps anchor validation injected and
// dependency-free; this test is the integration seam. It loads the real merged
// help source (docs/help/shall-help.v1.json), builds a real helpCenter index
// and passes the actual getHelpArticle + resolveHelpDeepLink resolver as the
// anchorExists callback. It then resolves all 46 content sets / 101 helpIds
// back through the same resolver, including per-entry anchor overrides.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  buildHelpIndex,
  getHelpArticle,
  resolveHelpDeepLink,
} from '../src/helpCenter.js';
import {
  CONTEXTUAL_HELP_CONTENT,
  CONTEXTUAL_HELP_ENTRIES,
  CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS,
  checkContextualHelpRegistry,
  answerContextualHelp,
  listContextualHelpEntries,
} from '../src/contextualHelp.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SOURCE_PATH = path.join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const SOURCE = JSON.parse(readFileSync(SOURCE_PATH, 'utf8'));
const INDEX = buildHelpIndex(SOURCE);
const SOURCE_ARTICLE_IDS = new Set(SOURCE.articles.map((article) => article.id));

const anchorCalls = { count: 0 };
const anchorExists = ({ articleId, slug, anchor }) => {
  anchorCalls.count += 1;
  const resolvedById = getHelpArticle(INDEX, articleId, 'en');
  const resolvedByLink = resolveHelpDeepLink(INDEX, `${slug}#${anchor}`, 'en');
  return Boolean(
    resolvedById
    && resolvedByLink
    && resolvedById.articleId === resolvedByLink.articleId
    && resolvedByLink.anchor === anchor
    && resolvedById.anchors.includes(anchor),
  );
};

test('contextualHelp anchors resolve against the real merged help source (46 content sets, 101 helpIds)', () => {
  const before = anchorCalls.count;
  const report = checkContextualHelpRegistry({ anchorExists });
  assert.equal(report.ok, true, JSON.stringify(report.errors));
  assert.deepEqual(report.errors, []);
  assert.equal(report.summary.entries, 101);
  assert.equal(report.summary.helpIds, 101);
  assert.equal(report.summary.contents, 46);
  assert.equal(report.summary.localizedBlocks, 92);
  assert.equal(report.summary.sectionsValidated, 46 * 2 * 12);
  assert.equal(report.summary.examples, 92);

  // One validator call per content-set default plus every entry-specific
  // override: 67 distinct references over 46 content sets and 101 helpIds.
  const expectedRefs = 46 + Object.keys(CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS).length;
  assert.equal(expectedRefs, 67);
  assert.equal(anchorCalls.count - before, expectedRefs);
  assert.equal(report.summary.articleRefsValidated, expectedRefs);

  const declaredArticleIds = new Set([
    ...Object.values(CONTEXTUAL_HELP_CONTENT).map((content) => content.articleId),
    ...Object.values(CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS).map((ref) => ref.articleId),
  ]);
  assert.deepEqual([...declaredArticleIds].filter((id) => !SOURCE_ARTICLE_IDS.has(id)), []);
  for (const helpId of Object.keys(CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS)) {
    assert.ok(CONTEXTUAL_HELP_ENTRIES.some((entry) => entry.helpId === helpId), helpId);
  }
});

test('all 46 content-set defaults and every entry-specific override point at real source anchors', () => {
  const contentIds = Object.keys(CONTEXTUAL_HELP_CONTENT);
  assert.equal(contentIds.length, 46);
  for (const [contentId, def] of Object.entries(CONTEXTUAL_HELP_CONTENT)) {
    assert.ok(SOURCE_ARTICLE_IDS.has(def.articleId), `${contentId} article ${def.articleId}`);
    assert.equal(anchorExists({ articleId: def.articleId, slug: def.slug, anchor: def.anchor }), true, contentId);
  }
  for (const [helpId, ref] of Object.entries(CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS)) {
    assert.ok(SOURCE_ARTICLE_IDS.has(ref.articleId), `${helpId} article ${ref.articleId}`);
    assert.equal(anchorExists({ ...ref }), true, helpId);
  }
});

test('every one of the 101 helpIds answers ok=true with a resolvable deep link in en and ar', () => {
  assert.equal(CONTEXTUAL_HELP_ENTRIES.length, 101);
  assert.equal(new Set(CONTEXTUAL_HELP_ENTRIES.map((entry) => entry.helpId)).size, 101);

  for (const entry of CONTEXTUAL_HELP_ENTRIES) {
    for (const locale of ['en', 'ar']) {
      const answer = answerContextualHelp({ helpId: entry.helpId, locale });
      assert.equal(answer.ok, true, `${entry.helpId}/${locale}`);
      assert.equal(answer.helpId, entry.helpId);
      assert.equal(answer.locale, locale);
      assert.equal(answer.fallbackUsed, false);
      assert.equal(answer.capabilities.readOnly, true);
      assert.equal(answer.capabilities.noAction, true);

      const ref = answer.articleRef;
      const byId = getHelpArticle(INDEX, ref.articleId, locale);
      const resolved = resolveHelpDeepLink(INDEX, `${ref.slug}#${ref.anchor}`, locale);
      assert.ok(byId, `${entry.helpId}/${locale}: article ${ref.articleId} exists`);
      assert.ok(resolved, `${entry.helpId}/${locale}: ${ref.slug}#${ref.anchor} resolves`);
      assert.equal(byId.articleId, resolved.articleId);
      assert.equal(byId.slug, ref.slug);
      assert.equal(resolved.anchor, ref.anchor);
      assert.ok(byId.anchors.includes(ref.anchor), `${entry.helpId}/${locale}: anchor ${ref.anchor}`);
      assert.ok(byId.body.some((section) => section.id === ref.anchor));
      assert.equal(byId.translationFallback.used, false);

      assert.equal(answer.articleAnchor, `${ref.articleId}#${ref.anchor}`);
      assert.equal(answer.deepLink, `help://article/${ref.articleId}?lang=${locale}#${ref.anchor}`);
    }
  }
});

test('listContextualHelpEntries exposes the same effective articleRef as each answer', () => {
  const listed = listContextualHelpEntries();
  assert.equal(listed.length, 101);
  for (const item of listed) {
    const answer = answerContextualHelp({ helpId: item.helpId });
    assert.equal(item.articleRef.source, answer.articleRef.source);
    assert.equal(item.articleRef.articleId, answer.articleRef.articleId);
    assert.equal(item.articleRef.slug, answer.articleRef.slug);
    assert.equal(item.articleRef.anchor, answer.articleRef.anchor);
  }
  assert.equal(listed.find((item) => item.helpId === 'workspace.delete').articleRef.articleId, 'workspace-deletion');
  assert.equal(listed.find((item) => item.helpId === 'chat.model').articleRef.anchor, 'model-selection');
});
