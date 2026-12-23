import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CONTEXTUAL_HELP_VERSION,
  CONTEXTUAL_HELP_SCHEMA,
  CONTEXTUAL_HELP_REGISTRY_SCHEMA,
  CONTEXTUAL_HELP_SOURCE_ID,
  CONTEXTUAL_HELP_LOCALES,
  CONTEXTUAL_HELP_REQUIRED_SECTIONS,
  CONTEXTUAL_HELP_TOPICS,
  CONTEXTUAL_HELP_REQUIRED_SURFACES,
  CONTEXTUAL_HELP_REQUIRED_DISABLED_HELP_IDS,
  CONTEXTUAL_HELP_CAPABILITIES,
  CONTEXTUAL_HELP_ENTRIES,
  CONTEXTUAL_HELP_CONTENT,
  CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS,
  CONTEXTUAL_HELP_REGISTRY,
  STEER_STAGE_ORDER,
  STEER_STAGE_HELP_IDS,
  FULL_ADMIN_HELP_ID,
  FULL_ADMIN_NEVER_GRANTABLE_ACTIONS,
  FULL_ADMIN_BOUNDARIES,
  ContextualHelpError,
  answerContextualHelp,
  resolveContextualHelp,
  resolveHelpLocale,
  buildHelpDeepLink,
  checkContextualHelpRegistry,
  createContextualHelpRegistry,
  listContextualHelpEntries,
  explainSteerStage,
  explainSteerStages,
  explainFullAdmin,
  fullAdminBoundariesForLocale,
  scanHelpText,
  sanitizeHelpExample,
  localeDirection,
} from '../src/contextualHelp.js';
import {
  EXECUTION_ACTION_MATRIX,
  FULL_ADMIN_GRANTABLE_ACTIONS,
} from '../src/executionPolicy.js';

const SOURCE = readFileSync(new URL('../src/contextualHelp.js', import.meta.url), 'utf8');
const EXPECTED_ANCHOR_CHECKS = 46 + Object.keys(CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS).length;

const cloneEntries = () => JSON.parse(JSON.stringify(CONTEXTUAL_HELP_ENTRIES));
const cloneContent = () => JSON.parse(JSON.stringify(CONTEXTUAL_HELP_CONTENT));

function englishOnlyRegistry() {
  const entries = cloneEntries();
  const content = cloneContent();
  for (const definition of Object.values(content)) delete definition.locales.ar;
  return createContextualHelpRegistry({
    entries,
    content,
    requiredLocales: ['en'],
    enforceCoverage: false,
  });
}

test('default registry passes structural validation and covers every H04 topic, surface and disabled-state gate', () => {
  const report = checkContextualHelpRegistry();
  assert.equal(report.ok, true);
  assert.deepEqual(report.errors, []);
  assert.equal(report.summary.entries, 101);
  assert.equal(report.summary.helpIds, 101);
  assert.equal(report.summary.contents, 46);
  assert.equal(report.summary.localizedBlocks, 92);
  assert.equal(report.summary.examples, 92);
  assert.equal(report.summary.sectionsValidated, 46 * 2 * 12);
  assert.equal(report.summary.stateVariants, 2);
  assert.deepEqual(report.coverage.missingConfirmationTopics, []);
  assert.deepEqual(report.coverage.missingRequiredSurfaces, []);
  assert.deepEqual(report.coverage.missingRequiredDisabledHelpIds, []);
  assert.equal(report.coverage.ok, true);
  assert.equal(report.coverage.confirmationTopics.length, CONTEXTUAL_HELP_TOPICS.length);
  assert.equal(report.coverage.confirmationTopics.length, 7);
  assert.equal(report.coverage.requiredSurfaces.length, CONTEXTUAL_HELP_REQUIRED_SURFACES.length);
  assert.equal(report.summary.requiredLocales.includes('en'), true);
  assert.equal(report.summary.requiredLocales.includes('ar'), true);
  assert.equal(CONTEXTUAL_HELP_REGISTRY.schema, CONTEXTUAL_HELP_REGISTRY_SCHEMA);
  assert.equal(CONTEXTUAL_HELP_REGISTRY.version, CONTEXTUAL_HELP_VERSION);
  assert.equal(CONTEXTUAL_HELP_REGISTRY.entries.length, 101);
  assert.ok(CONTEXTUAL_HELP_REGISTRY.entries.every((entry) => Object.isFrozen(entry)));
  assert.ok(Object.isFrozen(CONTEXTUAL_HELP_REGISTRY.content));
  assert.equal(CONTEXTUAL_HELP_LOCALES.length, 2);
});

test('every entry resolves by helpId and carries all twelve required sections in both required locales', () => {
  const helpIds = new Set();
  for (const entry of CONTEXTUAL_HELP_REGISTRY.entries) {
    assert.equal(helpIds.has(entry.helpId), false, `duplicate helpId ${entry.helpId}`);
    helpIds.add(entry.helpId);
    const answer = answerContextualHelp({ helpId: entry.helpId });
    assert.equal(answer.ok, true, entry.helpId);
    assert.equal(answer.helpId, entry.helpId);
    assert.equal(answer.schema, CONTEXTUAL_HELP_SCHEMA);
    assert.equal(answer.schema, 'shall.contextualHelp.answer.v1');
    assert.equal(answer.dataHelpId, entry.helpId);
    for (const section of CONTEXTUAL_HELP_REQUIRED_SECTIONS) {
      assert.equal(typeof answer.sections[section], 'string', `${entry.helpId} ${section}`);
      assert.ok(answer.sections[section].trim().length > 0, `${entry.helpId} ${section} is empty`);
    }
    assert.deepEqual(
      [...Object.keys(answer.sections)].filter((key) => CONTEXTUAL_HELP_REQUIRED_SECTIONS.includes(key)).sort(),
      [...CONTEXTUAL_HELP_REQUIRED_SECTIONS].sort(),
    );
    assert.equal(answer.plainAnswer.trim().length > 0, true);
    assert.equal(answer.examples.length > 0, true);
    assert.equal(answer.articleRef.source, CONTEXTUAL_HELP_SOURCE_ID);
    assert.equal(answer.articleRef.source, 'shall.help.source.v1');
    assert.match(answer.deepLink, /^help:\/\/article\/[a-z0-9-]+\?lang=(en|ar)#[a-z0-9-]+$/);
    const content = CONTEXTUAL_HELP_REGISTRY.content[entry.contentId];
    for (const locale of CONTEXTUAL_HELP_LOCALES) {
      const block = content.locales[locale];
      assert.ok(block, `${entry.contentId} ${locale}`);
      for (const section of CONTEXTUAL_HELP_REQUIRED_SECTIONS) {
        assert.equal(typeof block.sections[section], 'string');
        assert.ok(block.sections[section].trim().length > 0);
      }
    }
  }
  assert.equal(helpIds.size, 101);
});

test('a missing required section is reported precisely and blocks registry creation', () => {
  const entries = cloneEntries();
  const content = cloneContent();
  delete content['queue-send-now'].locales.en.sections.undo;
  const report = checkContextualHelpRegistry({ entries, content });
  assert.equal(report.ok, false);
  const issue = report.errors.find((error) => error.code === 'missing_section'
    && error.contentId === 'queue-send-now' && error.locale === 'en' && error.section === 'undo');
  assert.ok(issue, 'missing undo section is reported');
  assert.equal(issue.code, 'missing_section');
  const otherSections = CONTEXTUAL_HELP_REQUIRED_SECTIONS.filter((section) => section !== 'undo');
  assert.equal(report.errors.some((error) => error.code === 'missing_section' && otherSections.includes(error.section)), false);
  assert.throws(
    () => createContextualHelpRegistry({ entries, content }),
    (error) => error instanceof ContextualHelpError
      && error.code === 'invalid_registry'
      && error.details.errors.some((item) => item.code === 'missing_section' && item.section === 'undo'),
  );
  // The default registry is untouched by the mutated copy.
  assert.equal(checkContextualHelpRegistry().ok, true);
  for (const section of CONTEXTUAL_HELP_REQUIRED_SECTIONS) {
    assert.ok(CONTEXTUAL_HELP_CONTENT['queue-send-now'].locales.en.sections[section]);
  }
});

test('an empty or wrong-type required section is rejected for every locale', () => {
  const entries = cloneEntries();
  const content = cloneContent();
  content['steer'].locales.ar.sections.recovery = '   ';
  content['steer'].locales.en.sections.recovery = 42;
  const report = checkContextualHelpRegistry({ entries, content });
  assert.equal(report.ok, false);
  const empty = report.errors.find((error) => error.code === 'empty_section'
    && error.contentId === 'steer' && error.locale === 'ar' && error.field === 'sections.recovery');
  const wrongType = report.errors.find((error) => error.code === 'empty_section'
    && error.contentId === 'steer' && error.locale === 'en' && error.field === 'sections.recovery');
  assert.ok(empty);
  assert.ok(wrongType);
});

test('missing anchor is caught by the injected anchor validator without hard-coded article lists', () => {
  const calls = [];
  const anchorExists = (ref) => {
    calls.push(ref);
    return ref.contentId !== 'queue-send-now';
  };
  const report = checkContextualHelpRegistry({ anchorExists });
  assert.equal(report.ok, false);
  const missing = report.errors.find((error) => error.code === 'anchor_missing' && error.contentId === 'queue-send-now');
  assert.ok(missing);
  assert.equal(missing.articleId, 'queue-actions');
  assert.equal(missing.slug, 'queue-actions');
  assert.equal(missing.anchor, 'send-now');
  assert.equal(calls.length, EXPECTED_ANCHOR_CHECKS, 'anchorExists is called for every content default and entry-specific article reference');
  assert.ok(calls.every((ref) => ref.contentId && ref.articleId && ref.slug && ref.anchor));
  assert.ok(calls.every((ref) => Object.isFrozen(ref)));
  assert.equal(calls.filter((ref) => ref.helpId).length, Object.keys(CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS).length);
  assert.ok(calls.some((ref) => ref.helpId === 'workspace.delete' && ref.articleId === 'workspace-deletion' && ref.anchor === 'what'));
  assert.equal(report.errors.filter((error) => error.code === 'anchor_missing').length, 1);
  assert.throws(
    () => createContextualHelpRegistry({ anchorExists }),
    (error) => error.code === 'invalid_registry' && error.details.errors.some((item) => item.code === 'anchor_missing'),
  );
  // Default registry creation/use is unaffected when no external validator is passed.
  assert.equal(answerContextualHelp({ surface: 'queue', control: 'send-now' }).ok, true);
});

test('an anchor validator that throws is reported, not swallowed; anchor syntax is validated even without one', () => {
  const report = checkContextualHelpRegistry({ anchorExists: () => { throw new Error('help source unavailable'); } });
  assert.equal(report.ok, false);
  assert.equal(report.errors.filter((error) => error.code === 'anchor_validator_error').length, EXPECTED_ANCHOR_CHECKS);
  assert.ok(report.errors.every((error) => !String(error.message).includes('undefined')));
  assert.equal(checkContextualHelpRegistry({ anchorExists: 'not a function' }).errors[0].code, 'invalid_anchor_validator');

  const entries = cloneEntries();
  const content = cloneContent();
  content['queue-send-now'].anchor = 'Send Now!';
  const invalid = checkContextualHelpRegistry({ entries, content });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.some((error) => error.code === 'invalid_article_ref' && error.contentId === 'queue-send-now' && error.field === 'anchor'));
});

test('all seven consequential confirmation topics resolve to distinct entries with consequences shown before confirm', () => {
  const helpIds = new Set();
  const anchors = new Set();
  for (const topic of CONTEXTUAL_HELP_TOPICS) {
    const answer = answerContextualHelp({ confirmation: topic });
    assert.equal(answer.ok, true, topic);
    assert.equal(answer.helpId, `confirm.${topic}`);
    assert.equal(answer.kind, 'confirmation');
    assert.equal(answer.topic, topic);
    assert.equal(answer.tier, 'consequential');
    assert.equal(answer.presentation.placement, 'confirmation');
    assert.equal(answer.presentation.showBeforeConfirm, true);
    assert.ok(answer.presentation.consequenceSections.includes('effect'));
    assert.ok(answer.presentation.consequenceSections.includes('dataDestination'));
    assert.ok(answer.presentation.consequenceSections.includes('cost'));
    assert.ok(answer.presentation.consequenceSections.includes('undo'));
    assert.ok(answer.presentation.consequenceSections.includes('recovery'));
    assert.ok(answer.presentation.consequenceSections.includes('irreversibility'));
    for (const section of CONTEXTUAL_HELP_REQUIRED_SECTIONS) assert.ok(answer.sections[section].length > 0);
    helpIds.add(answer.helpId);
    anchors.add(answer.articleAnchor);
    // The same topic is reachable from its surface/control mapping.
    assert.equal(answerContextualHelp({ helpId: `confirm.${topic}` }).helpId, `confirm.${topic}`);
  }
  assert.equal(helpIds.size, 7);
  assert.equal(anchors.size, 7);
  assert.equal(answerContextualHelp({ confirmation: 'queue-action' }).articleRef.anchor, 'send-now');
  assert.equal(answerContextualHelp({ confirmation: 'queue-action' }).articleRef.articleId, 'queue-actions');
  const miss = answerContextualHelp({ confirmation: 'not-a-real-topic' });
  assert.equal(miss.ok, false);
  assert.equal(miss.code, 'help_not_mapped');
  assert.throws(() => answerContextualHelp({ confirmation: 'queue-action', surface: 'queue' }), (error) => error.code === 'invalid_context');
});

test('surface, control, action and disabled-state selectors resolve to exact stable helpIds and anchors', () => {
  const surface = answerContextualHelp({ surface: 'queue' });
  assert.equal(surface.helpId, 'surface.queue');
  assert.equal(surface.kind, 'surface');
  assert.equal(surface.tier, 'routine');
  assert.equal(surface.articleRef.anchor, 'not-running');
  assert.equal(surface.presentation.showBeforeConfirm, false);
  assert.deepEqual(surface.presentation.consequenceSections, []);

  const enabled = answerContextualHelp({ surface: 'queue', control: 'send-now' });
  assert.equal(enabled.helpId, 'queue.send-now');
  assert.equal(enabled.kind, 'control');
  assert.equal(enabled.tier, 'consequential');
  assert.equal(enabled.state, null);
  assert.equal(enabled.articleRef.anchor, 'send-now');
  assert.equal(enabled.deepLink, 'help://article/queue-actions?lang=en#send-now');
  assert.equal(enabled.presentation.showBeforeConfirm, true);
  assert.ok(enabled.presentation.consequenceSections.includes('irreversibility'));

  const disabled = answerContextualHelp({ surface: 'queue', control: 'send-now', state: 'disabled' });
  assert.equal(disabled.helpId, 'queue.send-now.disabled');
  assert.equal(disabled.state, 'disabled');
  assert.equal(disabled.articleRef.anchor, 'send-now');
  assert.notEqual(disabled.helpId, enabled.helpId);
  assert.notEqual(disabled.plainAnswer, enabled.plainAnswer);
  assert.match(disabled.plainAnswer, /disabled/i);

  const steerDisabled = answerContextualHelp({ surface: 'chat', control: 'steer', state: 'disabled' });
  assert.equal(steerDisabled.helpId, 'chat.steer.disabled');
  assert.equal(steerDisabled.articleRef.anchor, 'steer-vs-queue');
  assert.match(steerDisabled.plainAnswer, /disabled/i);

  const genericSteer = answerContextualHelp({ surface: 'chat', control: 'steer' });
  assert.equal(genericSteer.helpId, 'chat.steer');
  assert.equal(genericSteer.articleRef.anchor, 'steer-vs-queue');
  for (const stage of STEER_STAGE_ORDER) {
    const answer = answerContextualHelp({ surface: 'chat', control: 'steer', action: stage });
    assert.equal(answer.helpId, STEER_STAGE_HELP_IDS[stage]);
    assert.equal(answer.stage, stage);
    assert.equal(answer.articleRef.anchor, stage);
  }

  // A state falls back to the general entry only when no disabled variant exists.
  const cancel = answerContextualHelp({ surface: 'queue', control: 'cancel', state: 'disabled' });
  assert.equal(cancel.helpId, 'queue.cancel');
  assert.equal(cancel.state, null);

  // Every required disabled helpId exists; every state variant is distinct from its enabled sibling.
  for (const helpId of CONTEXTUAL_HELP_REQUIRED_DISABLED_HELP_IDS) {
    assert.ok(CONTEXTUAL_HELP_REGISTRY.entries.some((entry) => entry.helpId === helpId), helpId);
  }
  const stateEntries = CONTEXTUAL_HELP_REGISTRY.entries.filter((entry) => entry.state === 'disabled');
  assert.deepEqual(stateEntries.map((entry) => entry.helpId).sort(), [...CONTEXTUAL_HELP_REQUIRED_DISABLED_HELP_IDS].sort());

  // Other named H04 controls resolve too.
  for (const [surface, control] of [
    ['settings.permissions', 'mode'],
    ['settings.permissions', 'full-admin'],
    ['chat', 'model'],
    ['settings.plugins', 'grant'],
    ['workspace', 'switch'],
    ['remote', 'scopes'],
    ['backup', 'restore'],
    ['chat', 'emergency-stop'],
  ]) {
    const answer = answerContextualHelp({ surface, control });
    assert.equal(answer.ok, true, `${surface}/${control}`);
    assert.equal(answer.kind, 'control');
    assert.equal(answer.helpId.includes(surface.split('.')[0]), true);
  }
});

test('entry-specific article references override the content default and are validated by the same anchor callback', () => {
  const calls = [];
  const report = checkContextualHelpRegistry({
    anchorExists: (ref) => {
      calls.push(ref);
      return ref.helpId !== 'workspace.delete';
    },
  });
  assert.equal(report.ok, false);
  const missing = report.errors.find((error) => error.code === 'anchor_missing' && error.helpId === 'workspace.delete');
  assert.ok(missing);
  assert.equal(missing.contentId, 'destructive-recovery');
  assert.equal(missing.articleId, 'workspace-deletion');
  assert.equal(missing.slug, 'workspace-deletion');
  assert.equal(missing.anchor, 'what');
  assert.equal(report.errors.filter((error) => error.code === 'anchor_missing').length, 1);
  assert.deepEqual(
    Object.keys(CONTEXTUAL_HELP_ENTRY_ARTICLE_REFS).sort(),
    ['chat.model', 'queue.resume', 'remote.revoke-device', 'rich.response.bidi', 'rich.response.columns', 'rich.response.copy', 'rich.response.tables', 'settings.account-security.delete', 'settings.account-security.grant-consent', 'settings.account-security.recent-auth', 'settings.account-security.revoke', 'settings.account-security.terminal', 'settings.account-security.withdraw-consent', 'settings.models.default-model', 'settings.models.routing', 'settings.plugins.revoke', 'workspace.delete', 'workspace.tree.archive', 'workspace.tree.move', 'workspace.tree.restore', 'workspace.tree.smart-views'],
  );

  const model = answerContextualHelp({ surface: 'chat', control: 'model' });
  assert.equal(model.articleRef.articleId, 'models-privacy-budget');
  assert.equal(model.articleRef.anchor, 'model-selection');
  assert.equal(model.articleAnchor, 'models-privacy-budget#model-selection');
  assert.equal(model.deepLink, 'help://article/models-privacy-budget?lang=en#model-selection');
  assert.equal(model.deepLink, buildHelpDeepLink(model.articleRef));

  const revoke = answerContextualHelp({ surface: 'settings.plugins', control: 'revoke' });
  assert.equal(revoke.articleRef.articleId, 'plugin-permissions-oauth');
  assert.equal(revoke.articleRef.anchor, 'revoke');
  const workspaceDelete = answerContextualHelp({ surface: 'workspace', control: 'delete' });
  assert.equal(workspaceDelete.articleRef.articleId, 'workspace-deletion');
  assert.equal(workspaceDelete.articleRef.anchor, 'what');

  const listed = listContextualHelpEntries();
  assert.equal(listed.find((entry) => entry.helpId === 'queue.resume').articleRef.anchor, 'resume');
  assert.equal(listed.find((entry) => entry.helpId === 'remote.revoke-device').articleRef.anchor, 'lost-device');
  assert.equal(listed.find((entry) => entry.helpId === 'settings.models.default-model').articleRef.anchor, 'model-selection');
  // Entries that do not override still use their content default.
  assert.equal(listed.find((entry) => entry.helpId === 'queue.pause').articleRef.anchor, 'pause');
});

test('an unmapped but well-formed context is an explicit read-only miss, never a thrown error or silent action', () => {
  const miss = answerContextualHelp({ surface: 'not-a-surface' });
  assert.equal(miss.ok, false);
  assert.equal(miss.code, 'help_not_mapped');
  assert.equal(miss.schema, CONTEXTUAL_HELP_SCHEMA);
  assert.equal(miss.capabilities, CONTEXTUAL_HELP_CAPABILITIES);
  assert.equal(miss.actionTaken, 'none');
  assert.equal(miss.sideEffects, 'none');
  assert.equal(Object.isFrozen(miss), true);
  assert.equal('plainAnswer' in miss, false);
  assert.equal('deepLink' in miss, false);
  assert.equal(answerContextualHelp({ surface: 'queue', control: 'not-a-control' }).ok, false);
  assert.equal(answerContextualHelp({ surface: 'queue', control: 'send-now', action: 'not-an-action' }).ok, false);
  assert.equal(answerContextualHelp({ helpId: 'not.a.real.help' }).ok, false);
  assert.equal(answerContextualHelp({ surface: 'constructor' }).ok, false);
  assert.equal(answerContextualHelp({ helpId: 'constructor' }).ok, false);
  assert.equal(resolveContextualHelp({ surface: 'queue' }).helpId, answerContextualHelp({ surface: 'queue' }).helpId);
});

test('locale fallback is explicit: exact, region to base, unknown to English, and missing translation to English', () => {
  const exact = answerContextualHelp({ surface: 'queue', control: 'send-now', locale: 'en' });
  assert.equal(exact.locale, 'en');
  assert.equal(exact.requestedLocale, 'en');
  assert.equal(exact.fallbackUsed, false);
  assert.equal(exact.fallbackReason, null);
  assert.equal(exact.translationFallback, null);
  assert.equal(exact.fallbackNotice, null);
  assert.deepEqual(exact.fallbackChain, ['en']);
  assert.equal(exact.articleRef.fallbackUsed, false);

  const region = answerContextualHelp({ surface: 'queue', control: 'send-now', locale: 'ar-EG' });
  assert.equal(region.locale, 'ar');
  assert.equal(region.requestedLocale, 'ar-eg');
  assert.equal(region.fallbackUsed, true);
  assert.equal(region.fallbackReason, 'region_to_base');
  assert.deepEqual(region.fallbackChain, ['ar-eg', 'ar']);
  assert.equal(region.translationFallback.from, 'ar-eg');
  assert.equal(region.translationFallback.to, 'ar');
  assert.equal(region.translationFallback.reason, 'region_to_base');
  assert.equal(region.articleRef.locale, 'ar');
  assert.equal(region.articleRef.fallbackUsed, true);
  assert.equal(region.deepLink, 'help://article/queue-actions?lang=ar#send-now');
  assert.equal(region.direction, 'rtl');
  assert.ok(region.fallbackNotice.length > 0);
  assert.equal(region.availableLocales.includes('en'), true);
  assert.equal(region.availableLocales.includes('ar'), true);
  assert.notEqual(region.title, exact.title, 'Arabic title is localized');
  assert.equal(localeDirection('ar-EG'), 'rtl');
  assert.equal(localeDirection('en'), 'ltr');

  const unknown = answerContextualHelp({ surface: 'queue', control: 'send-now', locale: 'fr-CA' });
  assert.equal(unknown.locale, 'en');
  assert.equal(unknown.requestedLocale, 'fr-ca');
  assert.equal(unknown.fallbackUsed, true);
  assert.equal(unknown.fallbackReason, 'language_to_default');
  assert.deepEqual(unknown.fallbackChain, ['fr-ca', 'fr', 'en']);
  assert.equal(unknown.translationFallback.to, 'en');
  assert.match(unknown.fallbackNotice, /fr-ca/);
  assert.equal(unknown.articleRef.locale, 'en');

  const direct = resolveHelpLocale('EN-us', ['en', 'ar']);
  assert.equal(direct.requestedLocale, 'en-us');
  assert.equal(direct.locale, 'en');
  assert.equal(direct.fallbackReason, 'region_to_base');
  assert.deepEqual(direct.fallbackChain, ['en-us', 'en']);

  // The catalogue has no Arabic translation for this custom registry: the fallback must be explicit.
  const englishOnly = englishOnlyRegistry();
  const missing = answerContextualHelp({ surface: 'queue', control: 'send-now', locale: 'ar' }, { registry: englishOnly });
  assert.equal(missing.ok, true);
  assert.equal(missing.locale, 'en');
  assert.equal(missing.requestedLocale, 'ar');
  assert.equal(missing.fallbackUsed, true);
  assert.equal(missing.fallbackReason, 'language_to_default');
  assert.deepEqual(missing.fallbackChain, ['ar', 'en']);
  assert.deepEqual(missing.availableLocales, ['en']);
  assert.equal(missing.translationFallback.from, 'ar');
  assert.equal(missing.translationFallback.to, 'en');
  assert.equal(missing.articleRef.locale, 'en');
  assert.equal(missing.articleRef.fallbackUsed, true);
  assert.match(missing.fallbackNotice, /"ar"/);
  assert.equal(missing.direction, 'ltr');
  assert.equal(missing.a11y.lang, 'en');

  const arRegionMissing = answerContextualHelp({ surface: 'queue', control: 'send-now', locale: 'ar-EG' }, { registry: englishOnly });
  assert.equal(arRegionMissing.locale, 'en');
  assert.deepEqual(arRegionMissing.fallbackChain, ['ar-eg', 'ar', 'en']);

  assert.throws(() => answerContextualHelp({ surface: 'queue', locale: 'not a locale' }), (error) => error.code === 'invalid_locale');
  assert.throws(() => resolveHelpLocale('en', []), (error) => error.code === 'no_available_locales');
});

test('missing required translations fail validation explicitly instead of being silently hidden', () => {
  const entries = cloneEntries();
  const content = cloneContent();
  delete content['queue-send-now'].locales.ar;
  const report = checkContextualHelpRegistry({ entries, content });
  assert.equal(report.ok, false);
  const error = report.errors.find((item) => item.code === 'missing_translation'
    && item.contentId === 'queue-send-now' && item.locale === 'ar');
  assert.ok(error);
  // Still resolvable with explicit fallback when validation is relaxed for a partial translation set.
  const partial = createContextualHelpRegistry({ entries, content, requiredLocales: ['en'], enforceCoverage: false });
  const answer = answerContextualHelp({ surface: 'queue', control: 'send-now', locale: 'ar' }, { registry: partial });
  assert.equal(answer.ok, true);
  assert.equal(answer.locale, 'en');
  assert.equal(answer.fallbackUsed, true);
  assert.equal(answer.fallbackReason, 'language_to_default');
});

test('articleRef and deepLink are deterministic and validated', () => {
  const answer = answerContextualHelp({ surface: 'queue', control: 'send-now' });
  assert.deepEqual(Object.keys(answer.articleRef), ['source', 'articleId', 'slug', 'anchor', 'locale', 'fallbackUsed']);
  assert.equal(answer.articleRef.articleId, 'queue-actions');
  assert.equal(answer.articleRef.slug, 'queue-actions');
  assert.equal(answer.articleRef.anchor, 'send-now');
  assert.equal(answer.articleRef.locale, 'en');
  assert.equal(answer.articleRef.fallbackUsed, false);
  assert.equal(answer.deepLink, buildHelpDeepLink({ articleId: 'queue-actions', anchor: 'send-now', locale: 'en' }));
  assert.equal(answer.deepLink, 'help://article/queue-actions?lang=en#send-now');
  assert.equal(answer.articleAnchor, 'queue-actions#send-now');
  assert.equal(buildHelpDeepLink({ articleId: 'queue-actions', anchor: 'send-now', locale: 'ar-EG' }), 'help://article/queue-actions?lang=ar-eg#send-now');
  assert.throws(() => buildHelpDeepLink({ articleId: '../secret', anchor: 'x', locale: 'en' }), (error) => error.code === 'invalid_article_ref');
  assert.throws(() => buildHelpDeepLink({ articleId: 'queue', anchor: 'has space', locale: 'en' }), (error) => error.code === 'invalid_article_ref');
  assert.throws(() => buildHelpDeepLink({ articleId: 'queue', anchor: 'x', locale: 'bad locale' }), (error) => error.code === 'invalid_article_ref');
  assert.throws(() => buildHelpDeepLink(null), (error) => error.code === 'invalid_article_ref');
  assert.equal(CONTEXTUAL_HELP_REGISTRY.content['queue-send-now'].anchor, 'send-now');
});

test('help queries carry readOnly/noAction capabilities and cannot impersonate or invoke the described action', () => {
  assert.equal(CONTEXTUAL_HELP_CAPABILITIES.readOnly, true);
  assert.equal(CONTEXTUAL_HELP_CAPABILITIES.noAction, true);
  assert.equal(CONTEXTUAL_HELP_CAPABILITIES.invokesDescribedAction, false);
  assert.equal(CONTEXTUAL_HELP_CAPABILITIES.submitsPrompts, false);
  assert.equal(CONTEXTUAL_HELP_CAPABILITIES.writes, false);
  assert.equal(CONTEXTUAL_HELP_CAPABILITIES.network, false);
  assert.equal(CONTEXTUAL_HELP_CAPABILITIES.changesPermissions, false);
  assert.equal(CONTEXTUAL_HELP_CAPABILITIES.dispatch, undefined);
  assert.equal(CONTEXTUAL_HELP_CAPABILITIES.dispatches, false);
  assert.equal(CONTEXTUAL_HELP_CAPABILITIES.opensUi, false);
  assert.equal(Object.isFrozen(CONTEXTUAL_HELP_CAPABILITIES), true);

  const answer = answerContextualHelp({ surface: 'queue', control: 'delete' });
  assert.equal(answer.capabilities, CONTEXTUAL_HELP_CAPABILITIES);
  assert.equal(answer.actionTaken, 'none');
  assert.equal(answer.sideEffects, 'none');
  assert.equal(Object.isFrozen(answer.capabilities), true);
  assert.equal(answerContextualHelp({ surface: 'nope' }).capabilities, CONTEXTUAL_HELP_CAPABILITIES);

  let called = 0;
  const spy = () => { called += 1; return 'executed'; };
  assert.throws(() => answerContextualHelp({ surface: 'queue', control: 'delete', execute: spy }), (error) => error.code === 'invalid_context');
  assert.equal(called, 0, 'a smuggled callback is never invoked');
  assert.throws(() => answerContextualHelp({ surface: spy }), (error) => error.code === 'invalid_context');
  assert.equal(called, 0);
  assert.throws(() => answerContextualHelp({ surface: 'queue', control: spy }), (error) => error.code === 'invalid_context');
  assert.equal(called, 0);
  assert.throws(() => answerContextualHelp({ helpId: 'queue.delete', onConfirm: spy }), (error) => error.code === 'invalid_context');
  assert.equal(called, 0);
  assert.throws(() => answerContextualHelp({ surface: 'queue', confirmation: spy }), (error) => error.code === 'invalid_context');
  assert.equal(called, 0);

  let getterReads = 0;
  const getterContext = {};
  Object.defineProperty(getterContext, 'surface', {
    enumerable: true,
    get() { getterReads += 1; return 'queue'; },
  });
  assert.throws(() => answerContextualHelp(getterContext), (error) => error.code === 'invalid_context');
  assert.equal(getterReads, 0, 'getters are rejected without being invoked');

  assert.throws(() => answerContextualHelp(null), (error) => error.code === 'invalid_context');
  assert.throws(() => answerContextualHelp('queue'), (error) => error.code === 'invalid_context');
  assert.throws(() => answerContextualHelp(['queue']), (error) => error.code === 'invalid_context');
  assert.throws(() => answerContextualHelp({ surface: 'queue', locale: 7 }), (error) => error.code === 'invalid_locale');
  assert.throws(() => answerContextualHelp({ surface: 'queue', state: 'disabled' }), (error) => error.code === 'invalid_context');
  assert.throws(() => answerContextualHelp({ surface: 'queue', action: 'submission' }), (error) => error.code === 'invalid_context');
  assert.throws(() => answerContextualHelp({ helpId: 'queue.delete', surface: 'queue' }), (error) => error.code === 'invalid_context');
  assert.throws(() => answerContextualHelp({}, { registry: {}, extra: true }), (error) => error.code === 'invalid_options');

  // Answer state is deeply frozen; a caller cannot turn help data into command data.
  assert.equal(Object.isFrozen(answer), true);
  assert.equal(Object.isFrozen(answer.sections), true);
  assert.equal(Object.isFrozen(answer.examples[0]), true);
  assert.equal(Object.isFrozen(answer.a11y), true);
  assert.equal(Object.isFrozen(answer.presentation), true);
  assert.throws(() => { answer.title = 'changed'; }, TypeError);
  assert.throws(() => { answer.sections.effect = 'do it'; }, TypeError);
  assert.throws(() => { answer.capabilities.readOnly = false; }, TypeError);

  // No function on the public contract is an executor for the described action.
  assert.doesNotMatch(SOURCE, /^\s*import\s/m, 'module stays dependency-free');
  assert.doesNotMatch(SOURCE, /Date\.now|new Date\(|Math\.random|fetch\(|XMLHttpRequest|child_process|node:fs|node:http|process\.env/);
  assert.doesNotMatch(SOURCE, /\beval\(|new Function\(/);
});

test('keyboard, touch, screen-reader, motion, zoom, theme and RTL metadata are present on every answer', () => {
  const en = answerContextualHelp({ surface: 'chat', control: 'steer' });
  assert.equal(en.a11y.lang, 'en');
  assert.equal(en.a11y.dir, 'ltr');
  assert.equal(en.a11y.trigger.role, 'button');
  assert.equal(en.a11y.trigger.type, 'button');
  assert.equal(en.a11y.trigger.dataHelpId, en.helpId);
  assert.equal(en.a11y.trigger.id, 'help-trigger-chat.steer');
  assert.equal(en.a11y.trigger.ariaControls, 'help-panel-chat.steer');
  assert.equal(en.a11y.trigger.ariaHaspopup, 'dialog');
  assert.deepEqual(en.a11y.trigger.keyboardKeys, ['Enter', 'Space']);
  assert.equal(en.a11y.trigger.minTouchTargetCssPx, 44);
  assert.equal(en.a11y.trigger.hoverOnly, false);
  assert.equal(en.a11y.panel.role, 'dialog');
  assert.equal(en.a11y.panel.modal, false);
  assert.equal(en.a11y.panel.labelledBy, 'help-title-chat.steer');
  assert.equal(en.a11y.panel.describedBy, 'help-answer-chat.steer');
  assert.deepEqual(en.a11y.panel.closeKeys, ['Escape']);
  assert.equal(en.a11y.panel.returnFocusTo, 'help-trigger-chat.steer');
  assert.equal(en.a11y.panel.focusOnOpen, 'help-title-chat.steer');
  assert.equal(en.a11y.panel.hoverOnly, false);
  assert.deepEqual(en.a11y.keyboard.open, ['Enter', 'Space']);
  assert.deepEqual(en.a11y.keyboard.close, ['Escape']);
  assert.equal(en.a11y.keyboard.escapeCloses, true);
  assert.equal(en.a11y.keyboard.returnFocusTo, 'help-trigger-chat.steer');
  assert.equal(en.a11y.keyboard.allActionsReachableByKeyboard, true);
  assert.equal(en.a11y.touch.minTargetCssPx, 44);
  assert.equal(en.a11y.touch.hoverNotRequired, true);
  assert.equal(en.a11y.touch.supportsNarrowViewport, true);
  assert.equal(en.a11y.screenReader.announceOnOpen, 'polite');
  assert.equal(en.a11y.screenReader.headingLevel, 2);
  assert.equal(en.a11y.motion.reducedMotionRespected, true);
  assert.equal(en.a11y.motion.animationRequired, false);
  assert.equal(en.a11y.zoom.textZoomPercent, 200);
  assert.equal(en.a11y.zoom.reflowsAtCssPx, 320);
  assert.equal(en.a11y.zoom.noHorizontalScroll, true);
  assert.equal(en.a11y.theme.followsLightDark, true);
  assert.equal(en.a11y.theme.contrastNotByColorAlone, true);
  assert.equal(en.a11y.direction.rtl, false);
  assert.equal(en.a11y.direction.logicalPropertiesOnly, true);

  const ar = answerContextualHelp({ surface: 'chat', control: 'steer', locale: 'ar' });
  assert.equal(ar.a11y.lang, 'ar');
  assert.equal(ar.a11y.dir, 'rtl');
  assert.equal(ar.direction, 'rtl');
  assert.equal(ar.a11y.direction.rtl, true);
  assert.match(ar.a11y.trigger.ariaLabel, /^عرض المساعدة:/);
  assert.equal(ar.a11y.trigger.dataHelpId, 'chat.steer');
  assert.equal(ar.a11y.panel.closeLabel, 'إغلاق المساعدة');
  assert.equal(ar.deepLink.endsWith('#steer-vs-queue'), true);
  assert.equal(ar.deepLink.includes('lang=ar'), true);
});

test('Steer explains four distinct stages and never conflates submission, delivery, incorporation and completion', () => {
  assert.deepEqual([...STEER_STAGE_ORDER], ['submission', 'delivery', 'incorporation', 'completion']);
  const answers = explainSteerStages();
  assert.equal(answers.length, 4);
  assert.deepEqual(answers.map((answer) => answer.stage), [...STEER_STAGE_ORDER]);
  assert.deepEqual(answers.map((answer) => answer.stageIndex), [1, 2, 3, 4]);
  assert.equal(new Set(answers.map((answer) => answer.helpId)).size, 4);
  assert.equal(new Set(answers.map((answer) => answer.articleRef.anchor)).size, 4);
  assert.deepEqual(answers.map((answer) => answer.articleRef.anchor), ['submission', 'delivery', 'incorporation', 'completion']);
  assert.ok(answers.every((answer) => answer.articleRef.articleId === 'steer-and-delivery-lifecycle'));
  assert.ok(answers.every((answer) => answer.stageOrder === STEER_STAGE_ORDER));
  assert.ok(answers.every((answer) => answer.ok === true && answer.capabilities.readOnly === true && answer.capabilities.noAction === true));

  const [submission, delivery, incorporation, completion] = answers;
  assert.match(submission.plainAnswer, /records guidance and returns the new revision/i);
  assert.match(submission.sections.what, /queued or waiting/i);
  assert.match(delivery.plainAnswer, /next admits the steered prompt/i);
  assert.match(delivery.sections.effect, /dispatchBlocked/);
  assert.match(incorporation.plainAnswer, /Delivery is not incorporation/i);
  assert.match(incorporation.sections.what, /next claim/i);
  assert.match(completion.plainAnswer, /Completion is the terminal run state/i);
  assert.match(completion.sections.effect, /terminal state/i);

  assert.notEqual(submission.plainAnswer, delivery.plainAnswer);
  assert.notEqual(delivery.plainAnswer, incorporation.plainAnswer);
  assert.notEqual(incorporation.plainAnswer, completion.plainAnswer);
  assert.notEqual(submission.helpId, completion.helpId);

  const generic = answerContextualHelp({ surface: 'chat', control: 'steer' });
  assert.match(generic.plainAnswer, /owner-only action for a queued or waiting prompt/i);
  assert.match(generic.plainAnswer, /next admitted claim/i);
  assert.match(generic.plainAnswer, /running prompt cannot be steered mid-turn/i);
  assert.match(generic.sections.how, /Confirm stays disabled until you type/i);
  assert.match(generic.sections.effect, /never clears Stop/i);
  assert.match(generic.sections.recovery, /409 revision conflict/i);
  assert.equal(generic.helpId, 'chat.steer');
  assert.equal(generic.stage, null);

  const single = explainSteerStage('incorporation');
  assert.equal(single.helpId, 'chat.steer.stage.incorporation');
  assert.equal(single.stage, 'incorporation');
  assert.equal(single.stageIndex, 3);
  assert.equal(explainSteerStage('SUBMISSION').helpId, 'chat.steer.stage.submission');
  assert.throws(() => explainSteerStage('sent'), (error) => error.code === 'invalid_steer_stage');
  assert.throws(() => explainSteerStage(3), (error) => error.code === 'invalid_steer_stage');

  const disabled = answerContextualHelp({ surface: 'chat', control: 'steer', state: 'disabled' });
  assert.equal(disabled.helpId, 'chat.steer.disabled');
  assert.match(disabled.plainAnswer, /disabled/i);
  assert.match(disabled.plainAnswer, /running or claimed/i);
  assert.match(disabled.sections.recovery, /reload it/i);
  assert.equal(disabled.actionTaken, 'none');

  // Shipped semantics: Steer is a real queued/waiting action, never a mid-run injection.
  for (const answer of [...answers, generic, disabled]) {
    const text = [
      answer.title,
      answer.plainAnswer,
      ...Object.values(answer.sections),
      ...answer.examples.map((example) => example.body),
    ].join(' ');
    assert.doesNotMatch(text, /Steer is unavailable in this build|no Steer button|not shipped/i, answer.helpId);
  }

  const chat = answerContextualHelp({ surface: 'chat' });
  assert.match(chat.plainAnswer, /Steer is shipped for queued or waiting prompts/i);
  assert.doesNotMatch(chat.plainAnswer, /Steer is unavailable/i);
});

test('Full Admin explanation carries all required sections plus localized hard boundaries mirrored from the policy core', () => {
  const answer = explainFullAdmin();
  assert.equal(answer.ok, true);
  assert.equal(answer.helpId, FULL_ADMIN_HELP_ID);
  assert.equal(answer.helpId, 'settings.permissions.full-admin');
  assert.equal(answer.articleRef.anchor, 'boundaries');
  assert.equal(answer.articleRef.articleId, 'full-admin-access');
  for (const section of CONTEXTUAL_HELP_REQUIRED_SECTIONS) {
    assert.equal(typeof answer.sections[section], 'string');
    assert.ok(answer.sections[section].length > 0);
  }
  assert.equal(answer.boundaries.length, FULL_ADMIN_BOUNDARIES.length);
  assert.equal(answer.boundaries.length, 9);
  assert.deepEqual(answer.boundaries.map((boundary) => boundary.id), FULL_ADMIN_BOUNDARIES.map((boundary) => boundary.id));
  assert.deepEqual(answer.neverGrantableActions, FULL_ADMIN_NEVER_GRANTABLE_ACTIONS);
  assert.deepEqual(
    [...FULL_ADMIN_NEVER_GRANTABLE_ACTIONS].sort(),
    Object.values(EXECUTION_ACTION_MATRIX).filter((action) => action.category === 'govern').map((action) => action.name).sort(),
  );
  assert.equal(
    FULL_ADMIN_NEVER_GRANTABLE_ACTIONS.some((action) => FULL_ADMIN_GRANTABLE_ACTIONS.includes(action)),
    false,
  );
  for (const action of FULL_ADMIN_NEVER_GRANTABLE_ACTIONS) {
    assert.equal(Object.values(EXECUTION_ACTION_MATRIX).some((entry) => entry.name === action), true);
  }

  const ids = new Set(answer.boundaries.map((boundary) => boundary.id));
  for (const id of [
    'explicit_time_bound_grant', 'workspace_project_scoped', 'actual_membership_rechecked',
    'no_account_or_workspace_crossing', 'no_governance_actions', 'no_policy_bypass',
    'no_remote_full_admin', 'revocable_and_expiring', 'no_retroactive_undo',
  ]) assert.equal(ids.has(id), true, id);
  const allBoundaryText = answer.boundaries.map((boundary) => boundary.text).join(' ');
  assert.match(allBoundaryText, /time-bound/i);
  assert.match(allBoundaryText, /rechecked against your actual workspace membership/i);
  assert.match(allBoundaryText, /never grant account or workspace governance/i);
  assert.match(allBoundaryText, /does not bypass approval requirements, spending limits, egress or classification policy, emergency stop, or workspace isolation/i);
  assert.match(allBoundaryText, /never grantable/i);
  assert.match(allBoundaryText, /revocable at any time/i);
  assert.match(answer.sections.what, /never a stored default or a new account role/i);
  assert.match(answer.sections.undo, /Revoke the grant/i);
  assert.match(answer.sections.irreversibility, /side effects already executed stay/i);
  assert.match(answer.sections.dataDestination, /does not change where prompts or files are sent/i);

  const ar = explainFullAdmin({ locale: 'ar' });
  assert.equal(ar.locale, 'ar');
  assert.equal(ar.boundaries.length, 9);
  assert.match(ar.boundaries[0].text, /[\u0600-\u06FF]/);
  assert.equal(ar.a11y.dir, 'rtl');
  assert.notEqual(ar.title, answer.title);
  assert.deepEqual(fullAdminBoundariesForLocale('ar-EG').map((boundary) => boundary.id), answer.boundaries.map((boundary) => boundary.id));
  assert.equal(fullAdminBoundariesForLocale('en').length, 9);
});

test('examples are synthetic and secret-free; validation rejects secret-shaped text without echoing it', () => {
  // Every default text block scans clean, not just examples.
  for (const contentId of CONTEXTUAL_HELP_REGISTRY.contentIds) {
    const definition = CONTEXTUAL_HELP_REGISTRY.content[contentId];
    for (const locale of Object.keys(definition.locales)) {
      const block = definition.locales[locale];
      assert.deepEqual(scanHelpText(block.title), [], `${contentId}/${locale}/title`);
      assert.deepEqual(scanHelpText(block.plainAnswer), [], `${contentId}/${locale}/plainAnswer`);
      for (const section of CONTEXTUAL_HELP_REQUIRED_SECTIONS) {
        assert.deepEqual(scanHelpText(block.sections[section]), [], `${contentId}/${locale}/${section}`);
      }
      for (const example of block.examples) {
        assert.deepEqual(scanHelpText(example.title), [], `${contentId}/${locale} example title`);
        assert.deepEqual(scanHelpText(example.body), [], `${contentId}/${locale} example body`);
      }
    }
  }
  assert.equal(checkContextualHelpRegistry().ok, true);

  const syntheticSamples = [
    ['Authorization: Bearer abcdefghijklmnopqrstuvwxyz', 'bearer_token'],
    ['sk-' + 'proj-' + 'abcdefghijklmnopqrstuvwx' + '1234567890', 'provider_secret_key'],
    [`ghp_${'A'.repeat(30)}`, 'github_token'],
    ['AKIA' + 'B'.repeat(16), 'aws_access_key'],
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJkZW1vIn0.signaturevalue123', 'jwt'],
    ['password=hunter2!', 'credential_assignment'],
    ['https://demo:topsecret@example.test/path', 'url_with_credentials'],
    ['/Users/someone/Projects/demo/file.txt', 'absolute_user_home_path'],
    ['-----BEGIN EXAMPLE PRIVATE KEY-----', 'private_key_block'],
  ];
  for (const [text, rule] of syntheticSamples) {
    assert.ok(scanHelpText(text).includes(rule), `${rule} is detected`);
  }
  assert.deepEqual(scanHelpText('A safe synthetic example in example-workspace.'), []);

  for (const [text] of syntheticSamples) {
    const sanitized = sanitizeHelpExample(text);
    assert.ok(sanitized.includes('[REDACTED]'), 'secret-shaped content is redacted');
    assert.deepEqual(scanHelpText(sanitized), [], 'sanitized example scans clean');
  }
  assert.equal(sanitizeHelpExample('A safe synthetic example.'), 'A safe synthetic example.');
  assert.equal(sanitizeHelpExample(7), '');

  const entries = cloneEntries();
  const content = cloneContent();
  content['queue-send-now'].locales.en.examples[0].body = 'Run it with Authorization: Bearer abcdefghijklmnopqrstuvwxyz then continue.';
  const report = checkContextualHelpRegistry({ entries, content });
  assert.equal(report.ok, false);
  const issue = report.errors.find((error) => error.code === 'unsafe_text'
    && error.contentId === 'queue-send-now' && error.locale === 'en'
    && error.field === 'examples[0].body' && error.rule === 'bearer_token');
  assert.ok(issue);
  assert.equal(JSON.stringify(report).includes('abcdefghijklmnopqrstuvwxyz'), false, 'report never echoes the secret');
  assert.equal(Object.isFrozen(report.errors), true);

  // Sanitizing the same example makes the registry pass again (no false positives afterwards).
  content['queue-send-now'].locales.en.examples[0].body = sanitizeHelpExample(content['queue-send-now'].locales.en.examples[0].body);
  assert.equal(checkContextualHelpRegistry({ entries, content }).ok, true);
});

test('validation reports duplicate ids/matches, missing confirmation topics and missing content', () => {
  const entries = cloneEntries();
  entries.push({ ...entries[0] });
  entries.push({ helpId: 'queue.send-now.duplicate', kind: 'control', surface: 'queue', control: 'send-now', tier: 'consequential', contentId: 'queue-send-now' });
  entries.push({ helpId: 'confirm.unknown', kind: 'confirmation', topic: 'not-a-topic', tier: 'consequential', contentId: 'queue-action' });
  entries.push({ helpId: 'queue.missing-content', kind: 'control', surface: 'queue', control: 'missing', tier: 'routine', contentId: 'no-such-content' });
  const report = checkContextualHelpRegistry({ entries });
  assert.equal(report.ok, false);
  const codes = new Set(report.errors.map((error) => error.code));
  assert.ok(codes.has('duplicate_help_id'));
  assert.ok(codes.has('duplicate_match'));
  assert.ok(codes.has('invalid_confirmation_topic'));
  assert.ok(codes.has('missing_content'));

  const withoutConfirmations = cloneEntries().filter((entry) => entry.kind !== 'confirmation');
  const coverage = checkContextualHelpRegistry({ entries: withoutConfirmations });
  assert.equal(coverage.coverage.ok, false);
  assert.equal(coverage.coverage.missingConfirmationTopics.length, 7);
  assert.equal(coverage.ok, false);
  assert.throws(() => createContextualHelpRegistry({ entries: withoutConfirmations }), (error) => error.code === 'invalid_registry');
  // Coverage can be relaxed for partial registries while structural checks still apply.
  const partial = checkContextualHelpRegistry({ entries: withoutConfirmations, enforceCoverage: false });
  assert.equal(partial.coverage.ok, false);
  assert.equal(partial.errors.length, 0);
  assert.equal(partial.ok, true);
});

test('every default answer is deterministic, deeply frozen and leaves inputs untouched', () => {
  const context = Object.freeze({ surface: 'queue', control: 'send-now', locale: 'ar-EG' });
  const first = answerContextualHelp(context);
  const second = answerContextualHelp(context);
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(answerContextualHelp(context).deepLink, first.deepLink);
  assert.equal(Object.isFrozen(first), true);
  const before = JSON.stringify(CONTEXTUAL_HELP_CONTENT);
  assert.equal(JSON.stringify(CONTEXTUAL_HELP_CONTENT), before);
  assert.equal(Object.isFrozen(CONTEXTUAL_HELP_CONTENT), true);
  assert.equal(Object.isFrozen(CONTEXTUAL_HELP_ENTRIES), true);
  assert.equal(Object.isFrozen(CONTEXTUAL_HELP_REGISTRY), true);

  // listContextualHelpEntries is sorted, unique, frozen and exposes the UI hook id.
  const listed = listContextualHelpEntries();
  assert.equal(listed.length, 101);
  assert.deepEqual(listed.map((entry) => entry.helpId), [...listed.map((entry) => entry.helpId)].sort());
  assert.equal(new Set(listed.map((entry) => entry.helpId)).size, 101);
  assert.ok(listed.every((entry) => entry.articleRef.source === CONTEXTUAL_HELP_SOURCE_ID && entry.articleRef.anchor));
  assert.ok(Object.isFrozen(listed));
  assert.ok(listed.every((entry) => Object.isFrozen(entry)));
  assert.equal(listed.find((entry) => entry.helpId === 'queue.delete').articleRef.anchor, 'delete');
  assert.equal(listed.find((entry) => entry.helpId === 'chat.steer.disabled').state, 'disabled');

  // The exported default registry is exactly what the answer API uses.
  const check = checkContextualHelpRegistry();
  assert.equal(check.ok, true);
  assert.deepEqual(check.errors, []);
  assert.equal(Object.isFrozen(check), true);
  assert.equal(Object.isFrozen(check.errors), true);
});
