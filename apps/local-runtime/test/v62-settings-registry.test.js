import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SETTINGS_SCHEMA_VERSION, SETTINGS_SCOPES, CANONICAL_SECTION_IDS, SETTINGS_SECTIONS,
  SETTINGS_DEFINITIONS, SETTINGS_CONTROLS, SETTINGS_LEGACY_LINKS, SettingsRegistryError,
  normalizeSearchText, getSection, getSetting, getSectionSettings, getSectionControls, getDefaultSettings,
  validateSettingValue, createSettingsState, setScopedValue, getScopedValue, clearScopedValue,
  resetSetting, resetScope, resetAllSettings, resolveEffectiveSetting, resolveEffectiveSettings,
  getEffectiveValue, validateSettingsState, searchSettings, buildSettingsHash, buildSettingsDeepLink,
  parseSettingsDeepLink, resolveLegacySettingsLink, validateSettingsRegistry,
} from '../src/settingsRegistry.js';

const clone = (value) => structuredClone(value);
const set = (state, settingId, scope, scopeId, value) => setScopedValue(state, { settingId, scope, scopeId, value });
const get = (state, settingId, scope, scopeId) => getScopedValue(state, { settingId, scope, scopeId });
const throwsCode = (fn, code) => assert.throws(fn, (error) => {
  assert.ok(error instanceof SettingsRegistryError, 'expected SettingsRegistryError');
  assert.equal(error.name, 'SettingsRegistryError');
  assert.equal(error.code, code);
  return true;
});

test('V6.2 settings: canonical V6.2 sections are complete, ordered and all carry definitions', () => {
  assert.equal(SETTINGS_SCHEMA_VERSION, 1);
  assert.deepEqual(SETTINGS_SCOPES, ['owner', 'workspace', 'project']);
  assert.deepEqual([...CANONICAL_SECTION_IDS], [
    'general-desktop', 'appearance-accessibility', 'workspaces-projects', 'chat-composer', 'keyboard-shortcuts',
    'queue-execution', 'ai-models-agents', 'permissions-privacy-security', 'integrations-plugins',
    'remote-control-devices', 'notifications-automations', 'code-game-studio', 'storage-backup-recovery',
    'usage-costs', 'about-advanced',
  ]);
  assert.equal(SETTINGS_SECTIONS.length, 15);
  assert.deepEqual(SETTINGS_SECTIONS.map((section) => section.id), [...CANONICAL_SECTION_IDS]);
  assert.deepEqual(SETTINGS_SECTIONS.map((section) => section.title), [
    'General & Desktop', 'Appearance & Accessibility', 'Workspaces & Projects', 'Chat & Composer', 'Keyboard Shortcuts',
    'Queue & Execution', 'AI Models & Agents', 'Permissions Privacy & Security', 'Integrations & Plugins',
    'Remote Control & Devices', 'Notifications & Automations', 'Code & Game Studio', 'Storage Backup & Recovery',
    'Usage & Costs', 'About & Advanced',
  ]);
  for (const section of SETTINGS_SECTIONS) {
    assert.ok(getSectionSettings(section.id).length > 0, `${section.id} has at least one definition`);
    for (const definition of getSectionSettings(section.id)) assert.equal(definition.sectionId, section.id);
  }
  assert.ok(Object.isFrozen(SETTINGS_SECTIONS) && Object.isFrozen(SETTINGS_SECTIONS[0]) && Object.isFrozen(SETTINGS_SECTIONS[0].keywords));
  assert.ok(Object.isFrozen(SETTINGS_DEFINITIONS) && Object.isFrozen(SETTINGS_DEFINITIONS[0]));
  assert.ok(Object.isFrozen(SETTINGS_CONTROLS) && Object.isFrozen(SETTINGS_CONTROLS[0]));
});

test('V6.2 settings: registry integrity validator accepts the definitions, inventory and legacy links', () => {
  const result = validateSettingsRegistry();
  assert.deepEqual(result, { valid: true, errors: [] });
  assert.equal(new Set(SETTINGS_DEFINITIONS.map((definition) => definition.id)).size, SETTINGS_DEFINITIONS.length);
  assert.equal(SETTINGS_DEFINITIONS.length, 59);
  assert.equal(SETTINGS_CONTROLS.length, 39);
  assert.equal(SETTINGS_LEGACY_LINKS.length, 9);
  for (const definition of SETTINGS_DEFINITIONS) {
    assert.ok(['current', 'proposed'].includes(definition.status), `${definition.id} has a valid status`);
    assert.ok(Array.isArray(definition.allowedScopes) && definition.allowedScopes.length > 0);
    assert.ok(definition.allowedScopes.every((scope) => SETTINGS_SCOPES.includes(scope)));
    assert.ok(Array.isArray(definition.keywords) && Array.isArray(definition.aliases));
  }
  assert.ok(SETTINGS_DEFINITIONS.some((definition) => definition.status === 'current'));
  assert.ok(SETTINGS_DEFINITIONS.some((definition) => definition.status === 'proposed'));
});

test('V6.2 settings: normalized lookup resolves ids, titles, aliases, case and separators', () => {
  assert.equal(normalizeSearchText('  Permissions, Privacy & Security '), 'permissions privacy and security');
  assert.equal(normalizeSearchText('Café — naïve'), 'cafe naive');
  assert.equal(normalizeSearchText('RTL / العربية'), 'rtl العربية');
  assert.equal(normalizeSearchText('shall.v3.theme'), 'shall v3 theme');
  assert.equal(normalizeSearchText('--back_up--'), 'back up');
  assert.equal(normalizeSearchText(null), '');
  assert.equal(normalizeSearchText('   '), '');

  assert.equal(getSection('Appearance & Accessibility').id, 'appearance-accessibility');
  assert.equal(getSection('APPEARANCE_ACCESSIBILITY').id, 'appearance-accessibility');
  assert.equal(getSection('theme').id, 'appearance-accessibility');
  assert.equal(getSection('a11y').id, 'appearance-accessibility');
  assert.equal(getSection('usage-costs').id, 'usage-costs');
  assert.equal(getSection('not a section'), null);
  assert.equal(getSection(''), null);
  assert.equal(getSection(null), null);

  assert.equal(getSetting('appearance.theme').id, 'appearance.theme');
  assert.equal(getSetting('APPEARANCE.THEME').id, 'appearance.theme');
  assert.equal(getSetting('Theme').id, 'appearance.theme');
  assert.equal(getSetting('appearance-theme').id, 'appearance.theme');
  assert.equal(getSetting('shall.v3.theme').id, 'appearance.theme');
  assert.equal(getSetting('concurrency').id, 'queue.maxConcurrency');
  assert.equal(getSetting('not a setting'), null);
  assert.equal(getSetting(''), null);

  assert.deepEqual(getSectionSettings('theme').map((definition) => definition.id), [
    'appearance.theme', 'appearance.reduceMotion', 'appearance.fontScale', 'appearance.density',
  ]);
  assert.deepEqual(getSectionSettings('does-not-exist'), []);
  assert.ok(getSectionControls('appearance-accessibility').some((control) => control.id === 'v3.settings.theme'));
  assert.deepEqual(getSectionControls('does-not-exist'), []);
});

test('V6.2 settings: search is normalized, ranked, AND-tokenized and filterable', () => {
  const theme = searchSettings('theme');
  assert.equal(theme[0].kind, 'setting');
  assert.equal(theme[0].id, 'appearance.theme');
  assert.equal(typeof theme[0].score, 'number');
  assert.ok(searchSettings('thème').some((result) => result.id === 'appearance.theme'), 'diacritics are removed');
  assert.equal(searchSettings('back up')[0].id, 'storage.autoBackup', 'compact query matches "backups"');
  assert.equal(searchSettings('RTL', { kinds: ['setting'] })[0].id, 'general.language');
  assert.ok(searchSettings('العربية', { kinds: ['setting'] }).some((result) => result.id === 'general.language'));
  assert.equal(searchSettings('permissions, privacy & security')[0].id, 'permissions-privacy-security');
  assert.equal(searchSettings('dark mode')[0].id, 'appearance.theme');
  assert.equal(searchSettings('diagnose', { kinds: ['control'] })[0].id, 'v3.settings.diagnose');
  assert.ok(searchSettings('owner report', { kinds: ['control'] }).some((result) => result.id === 'v3.settings.owner-report'));
  assert.ok(searchSettings('keyboard shortcuts').some((result) => result.kind === 'section' && result.id === 'keyboard-shortcuts'));

  assert.deepEqual(searchSettings('theme quantum'), [], 'every query token must match');
  assert.deepEqual(searchSettings(''), []);
  assert.deepEqual(searchSettings('   '), []);
  assert.deepEqual(searchSettings('###'), []);

  const filtered = searchSettings('theme', { sectionId: 'appearance-accessibility', kinds: ['setting'] });
  assert.ok(filtered.length > 0);
  assert.ok(filtered.every((result) => result.sectionId === 'appearance-accessibility' && result.kind === 'setting'));
  assert.deepEqual(searchSettings('theme', { sectionId: 'does-not-exist' }), []);

  const limited = searchSettings('theme', { limit: 2 });
  assert.equal(limited.length, 2);
  assert.ok(limited[0].score >= limited[1].score);
  const again = searchSettings('theme', { limit: 2 });
  assert.deepEqual(again, limited, 'search ordering is deterministic');
  assert.deepEqual(searchSettings('theme', { kinds: ['section'] }).map((result) => result.kind).every((kind) => kind === 'section'), true);

  throwsCode(() => searchSettings('theme', { limit: 0 }), 'settings/invalid-query');
  throwsCode(() => searchSettings('theme', { limit: 201 }), 'settings/invalid-query');
  throwsCode(() => searchSettings('theme', { limit: 1.5 }), 'settings/invalid-query');
  throwsCode(() => searchSettings('theme', { kinds: ['nope'] }), 'settings/invalid-query');
  throwsCode(() => searchSettings('theme', null), 'settings/invalid-query');
});

test('V6.2 settings: defaults and per-type value validation are deterministic', () => {
  const defaults = getDefaultSettings();
  assert.equal(Object.keys(defaults).length, SETTINGS_DEFINITIONS.length);
  assert.equal(defaults['appearance.theme'], 'system');
  assert.equal(defaults['permissions.mode'], 'auto');
  assert.equal(defaults['usage.additionalSpendUsd'], 0);
  assert.equal(defaults['usage.allowPaidApis'], false);
  assert.deepEqual(defaults['permissions.allowedCapabilities'], ['read', 'propose', 'edit', 'test']);
  defaults['permissions.allowedCapabilities'].push('network');
  assert.deepEqual(getDefaultSettings()['permissions.allowedCapabilities'], ['read', 'propose', 'edit', 'test']);

  assert.deepEqual(validateSettingValue('appearance.theme', 'dark'), { valid: true, settingId: 'appearance.theme', value: 'dark', errors: [] });
  assert.equal(validateSettingValue('appearance.theme', 'neon').valid, false);
  assert.equal(validateSettingValue('appearance.theme', 'neon').errors[0].code, 'settings/invalid-value');
  assert.equal(validateSettingValue('queue.maxConcurrency', 5).valid, true);
  assert.equal(validateSettingValue('queue.maxConcurrency', 0).valid, false);
  assert.equal(validateSettingValue('queue.maxConcurrency', 21).valid, false);
  assert.equal(validateSettingValue('queue.maxConcurrency', 2.5).valid, false);
  assert.equal(validateSettingValue('queue.maxConcurrency', '5').valid, false);
  assert.equal(validateSettingValue('chat.sendOnEnter', 'yes').valid, false);
  assert.equal(validateSettingValue('ai.defaultModel', 'x'.repeat(200)).valid, true);
  assert.equal(validateSettingValue('ai.defaultModel', 'x'.repeat(201)).valid, false);
  assert.equal(validateSettingValue('general.language', 'ar').valid, true);
  assert.equal(validateSettingValue('general.language', 'fr').valid, false);

  const duplicate = validateSettingValue('permissions.allowedCapabilities', ['test', 'read', 'read']);
  assert.equal(duplicate.valid, false);
  const outOfOrder = validateSettingValue('permissions.allowedCapabilities', ['test', 'read']);
  assert.equal(outOfOrder.valid, true);
  assert.deepEqual(outOfOrder.value, ['read', 'test']);
  assert.equal(validateSettingValue('permissions.allowedCapabilities', ['read', 'root']).valid, false);
  assert.equal(validateSettingValue('permissions.allowedCapabilities', 'read').valid, false);
  assert.deepEqual(validateSettingValue('game.defaultPlatforms', ['ios', 'android']).value, ['android', 'ios']);

  const unknown = validateSettingValue('not.a.setting', 1);
  assert.equal(unknown.valid, false);
  assert.equal(unknown.errors[0].code, 'settings/unknown-setting');
});

test('V6.2 settings: set/get/clear are immutable, pure and idempotent', () => {
  const empty = createSettingsState();
  assert.deepEqual(empty, { schemaVersion: 1, owner: {}, workspace: {}, project: {} });
  const before = clone(empty);
  const one = set(empty, 'appearance.theme', 'owner', 'o1', 'dark');
  assert.deepEqual(empty, before, 'input state is not mutated');
  assert.notEqual(one, empty);
  assert.notEqual(one.owner, empty.owner);
  assert.equal(get(one, 'appearance.theme', 'owner', 'o1'), 'dark');
  assert.equal(get(one, 'appearance.theme', 'owner', 'missing'), undefined);
  assert.equal(get(one, 'appearance.theme', 'workspace', 'w1'), undefined);

  const two = set(one, 'general.language', 'owner', 'o1', 'ar');
  assert.equal(get(two, 'appearance.theme', 'owner', 'o1'), 'dark');
  assert.equal(get(two, 'general.language', 'owner', 'o1'), 'ar');
  assert.notEqual(two.owner.o1, one.owner.o1, 'edited bucket is copied');
  assert.equal(get(one, 'general.language', 'owner', 'o1'), undefined);

  const three = clearScopedValue(two, { settingId: 'appearance.theme', scope: 'owner', scopeId: 'o1' });
  assert.equal(get(three, 'appearance.theme', 'owner', 'o1'), undefined);
  assert.equal(get(three, 'general.language', 'owner', 'o1'), 'ar');
  assert.equal(get(two, 'appearance.theme', 'owner', 'o1'), 'dark', 'clear returns a new state');
  assert.equal(clearScopedValue(three, { settingId: 'appearance.theme', scope: 'owner', scopeId: 'o1' }), three, 'second clear is a no-op reference');

  const single = set(createSettingsState(), 'queue.autoRecovery', 'project', 'p1', false);
  const cleared = clearScopedValue(single, { settingId: 'queue.autoRecovery', scope: 'project', scopeId: 'p1' });
  assert.equal(Object.hasOwn(cleared.project, 'p1'), false, 'empty bucket is removed');

  const normalized = set(createSettingsState(), 'permissions.allowedCapabilities', 'owner', 'o1', ['test', 'read']);
  assert.deepEqual(get(normalized, 'permissions.allowedCapabilities', 'owner', 'o1'), ['read', 'test']);
});

test('V6.2 settings: writers reject unknown ids/scopes, disallowed scopes, invalid values and missing state', () => {
  const base = createSettingsState();
  throwsCode(() => set(base, 'not.a.setting', 'owner', 'o1', true), 'settings/unknown-setting');
  throwsCode(() => set(base, 'appearance.theme', 'device', 'd1', 'dark'), 'settings/invalid-scope');
  throwsCode(() => set(base, 'general.language', 'workspace', 'w1', 'ar'), 'settings/scope-not-allowed');
  throwsCode(() => set(base, 'permissions.mode', 'project', 'p1', 'full_admin'), 'settings/invalid-value');
  throwsCode(() => set(base, 'appearance.theme', 'owner', '', 'dark'), 'settings/scope-id-required');
  throwsCode(() => set(base, 'appearance.theme', 'owner', '   ', 'dark'), 'settings/scope-id-required');
  throwsCode(() => set(base, 'appearance.theme', 'owner', 'o1', 'neon'), 'settings/invalid-value');
  throwsCode(() => set(base, 'queue.maxConcurrency', 'owner', 'o1', 21), 'settings/invalid-value');
  throwsCode(() => set(base, 'queue.maxConcurrency', 'owner', 'o1', 20.5), 'settings/invalid-value');
  throwsCode(() => set(base, 'permissions.allowedCapabilities', 'owner', 'o1', ['read', 'read']), 'settings/invalid-value');
  throwsCode(() => set(base, 'permissions.allowedCapabilities', 'owner', 'o1', ['read', 'root']), 'settings/invalid-value');
  throwsCode(() => set({}, 'appearance.theme', 'owner', 'o1', 'dark'), 'settings/invalid-state');
  throwsCode(() => set({ ...createSettingsState(), extra: {} }, 'appearance.theme', 'owner', 'o1', 'dark'), 'settings/invalid-state');
  throwsCode(() => get(base, 'not.a.setting', 'owner', 'o1'), 'settings/unknown-setting');
  throwsCode(() => set(base, 'general.language', 'workspace', 'w1', 'ar'), 'settings/scope-not-allowed');
  assert.deepEqual(base, createSettingsState(), 'failed writes never mutate the base state');
});

test('V6.2 settings: restrictOnly values cannot exceed the default ceiling at any scope', () => {
  const base = createSettingsState();
  throwsCode(() => set(base, 'chat.defaultExecutionMode', 'project', 'p1', 'execute'), 'settings/elevation-not-allowed');
  throwsCode(() => set(base, 'chat.defaultExecutionMode', 'owner', 'o1', 'autonomous'), 'settings/elevation-not-allowed');
  assert.equal(set(base, 'chat.defaultExecutionMode', 'project', 'p1', 'plan').project.p1['chat.defaultExecutionMode'], 'plan');

  throwsCode(() => set(base, 'ai.allowDiscoveredModels', 'owner', 'o1', true), 'settings/elevation-not-allowed');
  assert.equal(set(base, 'ai.allowDiscoveredModels', 'workspace', 'w1', false).workspace.w1['ai.allowDiscoveredModels'], false);

  throwsCode(() => set(base, 'usage.additionalSpendUsd', 'owner', 'o1', 1), 'settings/elevation-not-allowed');
  assert.equal(set(base, 'usage.additionalSpendUsd', 'project', 'p1', 0).project.p1['usage.additionalSpendUsd'], 0);
  throwsCode(() => set(base, 'usage.allowPaidApis', 'owner', 'o1', true), 'settings/elevation-not-allowed');
  assert.equal(set(base, 'usage.allowPaidApis', 'workspace', 'w1', false).workspace.w1['usage.allowPaidApis'], false);

  throwsCode(() => set(base, 'permissions.allowedCapabilities', 'owner', 'o1', ['read', 'network']), 'settings/elevation-not-allowed');
  assert.deepEqual(set(base, 'permissions.allowedCapabilities', 'owner', 'o1', ['edit', 'read']).owner.o1['permissions.allowedCapabilities'], ['read', 'edit']);

  assert.equal(set(base, 'queue.maxConcurrency', 'owner', 'o1', 20).owner.o1['queue.maxConcurrency'], 20);
  assert.equal(set(base, 'permissions.mode', 'owner', 'o1', 'manual').owner.o1['permissions.mode'], 'manual');
  assert.deepEqual(base, createSettingsState());
});

test('V6.2 settings: override inheritance uses default → owner → workspace → project and needs explicit context ids', () => {
  let state = createSettingsState();
  state = set(state, 'general.experienceMode', 'owner', 'o1', 'professional');
  state = set(state, 'general.experienceMode', 'workspace', 'w1', 'command');
  state = set(state, 'general.experienceMode', 'project', 'p1', 'simple');
  state = set(state, 'general.experienceMode', 'workspace', 'w2', 'simple');
  const context = { ownerId: 'o1', workspaceId: 'w1', projectId: 'p1' };

  const detail = resolveEffectiveSetting(state, context, 'general.experienceMode');
  assert.equal(detail.value, 'simple');
  assert.equal(detail.source.scope, 'project');
  assert.equal(detail.source.scopeId, 'p1');
  assert.equal(detail.clamped, false);
  assert.equal(detail.restrictOnly, false);
  assert.equal(detail.defaultValue, 'simple');
  assert.deepEqual(detail.layers.map((layer) => [layer.scope, layer.value, layer.status]), [
    ['owner', 'professional', 'overridden'],
    ['workspace', 'command', 'overridden'],
    ['project', 'simple', 'applied'],
  ]);

  const w2 = resolveEffectiveSetting(state, { ownerId: 'o1', workspaceId: 'w2' }, 'general.experienceMode');
  assert.equal(w2.value, 'simple');
  assert.equal(w2.source.scope, 'workspace');
  assert.equal(w2.source.scopeId, 'w2');
  assert.deepEqual(w2.layers.map((layer) => [layer.scope, layer.status]), [['owner', 'overridden'], ['workspace', 'applied']]);

  const workspaceOnly = resolveEffectiveSetting(state, { workspaceId: 'w2' }, 'general.experienceMode');
  assert.equal(workspaceOnly.value, 'simple');
  assert.equal(workspaceOnly.source.scope, 'workspace', 'missing ownerId does not guess the owner layer');
  assert.deepEqual(workspaceOnly.layers.map((layer) => layer.scope), ['workspace']);

  const bare = resolveEffectiveSetting(state, {}, 'general.experienceMode');
  assert.equal(bare.value, 'simple');
  assert.deepEqual(bare.source, { scope: 'default', scopeId: null });
  assert.deepEqual(bare.layers, []);
  assert.equal(bare.clamped, false);

  assert.equal(getEffectiveValue(state, context, 'general.experienceMode'), 'simple');
  const all = resolveEffectiveSettings(state, context);
  assert.deepEqual(Object.keys(all), SETTINGS_DEFINITIONS.map((definition) => definition.id));
  assert.equal(all['general.experienceMode'].value, 'simple');
  assert.equal(all['appearance.theme'].value, 'system');
  assert.equal(all['appearance.theme'].source.scope, 'default');

  throwsCode(() => resolveEffectiveSetting(state, { ownerId: '' }, 'general.experienceMode'), 'settings/invalid-context');
  throwsCode(() => resolveEffectiveSetting(state, 'o1', 'general.experienceMode'), 'settings/invalid-context');
  throwsCode(() => resolveEffectiveSetting(state, context, 'not.a.setting'), 'settings/unknown-setting');
  throwsCode(() => resolveEffectiveSetting({}, context, 'general.experienceMode'), 'settings/invalid-state');
});

test('V6.2 settings: restrictOnly layer inheritance clamps wider narrower layers and records provenance', () => {
  let state = createSettingsState();
  state = set(state, 'queue.maxConcurrency', 'owner', 'o1', 12);
  state = set(state, 'queue.maxConcurrency', 'workspace', 'w1', 16); // valid against the default 20, wider than owner's 12
  state = set(state, 'queue.maxConcurrency', 'project', 'p1', 8);
  const context = { ownerId: 'o1', workspaceId: 'w1', projectId: 'p1' };

  let detail = resolveEffectiveSetting(state, context, 'queue.maxConcurrency');
  assert.equal(detail.value, 8);
  assert.equal(detail.source.scope, 'project');
  assert.equal(detail.source.scopeId, 'p1');
  assert.equal(detail.clamped, true);
  assert.equal(detail.restrictOnly, true);
  assert.deepEqual(detail.layers.map((layer) => [layer.scope, layer.value, layer.status]), [
    ['owner', 12, 'applied'], ['workspace', 16, 'elevation-blocked'], ['project', 8, 'applied'],
  ]);

  detail = resolveEffectiveSetting(state, { ownerId: 'o1', workspaceId: 'w1' }, 'queue.maxConcurrency');
  assert.equal(detail.value, 12);
  assert.equal(detail.source.scope, 'owner');
  assert.equal(detail.clamped, true);
  assert.deepEqual(detail.layers.map((layer) => layer.status), ['applied', 'elevation-blocked']);

  detail = resolveEffectiveSetting(state, { workspaceId: 'w1' }, 'queue.maxConcurrency');
  assert.equal(detail.value, 16, 'with no ownerId in context only the workspace layer and the default cap apply');
  assert.equal(detail.source.scope, 'workspace');
  assert.equal(detail.clamped, false);

  detail = resolveEffectiveSetting(state, context, 'queue.parallelExecution');
  assert.equal(detail.value, true);
  assert.deepEqual(detail.source, { scope: 'default', scopeId: null });

  state = set(state, 'queue.parallelExecution', 'owner', 'o1', false);
  state = set(state, 'queue.parallelExecution', 'workspace', 'w1', true);
  detail = resolveEffectiveSetting(state, context, 'queue.parallelExecution');
  assert.equal(detail.value, false);
  assert.equal(detail.source.scope, 'owner');
  assert.equal(detail.clamped, true);
  assert.deepEqual(detail.layers.map((layer) => layer.status), ['applied', 'elevation-blocked']);

  state = set(state, 'permissions.mode', 'owner', 'o1', 'manual');
  state = set(state, 'permissions.mode', 'workspace', 'w1', 'auto');
  detail = resolveEffectiveSetting(state, context, 'permissions.mode');
  assert.equal(detail.value, 'manual');
  assert.equal(detail.source.scope, 'owner');
  assert.equal(detail.clamped, true);
  assert.deepEqual(detail.layers.map((layer) => layer.status), ['applied', 'elevation-blocked']);
});

test('V6.2 settings: multi-enum restrictOnly inheritance intersects capability sets and blocks additions', () => {
  let state = createSettingsState();
  state = set(state, 'permissions.allowedCapabilities', 'owner', 'o1', ['read', 'edit']);
  state = set(state, 'permissions.allowedCapabilities', 'workspace', 'w1', ['read', 'test']);
  state = set(state, 'permissions.allowedCapabilities', 'project', 'p1', ['read']);
  const context = { ownerId: 'o1', workspaceId: 'w1', projectId: 'p1' };

  let detail = resolveEffectiveSetting(state, context, 'permissions.allowedCapabilities');
  assert.deepEqual(detail.value, ['read']);
  assert.equal(detail.source.scope, 'project');
  assert.equal(detail.clamped, true);
  assert.deepEqual(detail.layers.map((layer) => [layer.scope, layer.value, layer.status]), [
    ['owner', ['read', 'edit'], 'applied'],
    ['workspace', ['read', 'test'], 'elevation-blocked'],
    ['project', ['read'], 'applied'],
  ]);

  detail = resolveEffectiveSetting(state, { ownerId: 'o1', workspaceId: 'w1' }, 'permissions.allowedCapabilities');
  assert.deepEqual(detail.value, ['read', 'edit']);
  assert.equal(detail.source.scope, 'owner');
  assert.equal(detail.clamped, true);
  assert.deepEqual(detail.layers.map((layer) => layer.status), ['applied', 'elevation-blocked']);

  detail = resolveEffectiveSetting(state, { ownerId: 'o1' }, 'permissions.allowedCapabilities');
  assert.deepEqual(detail.value, ['read', 'edit']);
  assert.equal(detail.clamped, false);

  const validated = validateSettingsState(state);
  assert.equal(validated.valid, true, 'validly stored workspace values may still be clamped by a broader effective cap');
});

test('V6.2 settings: raw/imported states cannot elevate permissions or bypass allowed scopes', () => {
  const raw = {
    schemaVersion: 1,
    owner: { o1: { 'usage.allowPaidApis': true } },
    workspace: { w1: { 'general.language': 'ar' } },
    project: {},
  };
  const paid = resolveEffectiveSetting(raw, { ownerId: 'o1' }, 'usage.allowPaidApis');
  assert.equal(paid.value, false);
  assert.deepEqual(paid.source, { scope: 'default', scopeId: null });
  assert.equal(paid.clamped, true);
  assert.equal(paid.layers[0].status, 'elevation-blocked');

  const language = resolveEffectiveSetting(raw, { workspaceId: 'w1' }, 'general.language');
  assert.equal(language.value, 'en');
  assert.equal(language.source.scope, 'default');
  assert.equal(language.clamped, true);
  assert.equal(language.layers[0].status, 'scope-not-allowed');

  const rawValidation = validateSettingsState(raw);
  assert.equal(rawValidation.valid, false);
  assert.ok(rawValidation.errors.some((error) => error.code === 'settings/elevation-not-allowed' && error.path === 'owner.o1.usage.allowPaidApis'));
  assert.ok(rawValidation.errors.some((error) => error.code === 'settings/scope-not-allowed' && error.path === 'workspace.w1.general.language'));

  const unknown = { ...createSettingsState(), owner: { o1: { 'not.a.setting': 1, 'usage.additionalSpendUsd': 0 } } };
  assert.equal(resolveEffectiveSetting(unknown, { ownerId: 'o1' }, 'usage.additionalSpendUsd').value, 0);
  const unknownValidation = validateSettingsState(unknown);
  assert.equal(unknownValidation.valid, false);
  assert.ok(unknownValidation.errors.some((error) => error.code === 'settings/unknown-setting' && error.path === 'owner.o1.not.a.setting'));

  const invalidStored = { schemaVersion: 1, owner: { o1: { 'appearance.theme': 'neon' } }, workspace: {}, project: {} };
  throwsCode(() => resolveEffectiveSetting(invalidStored, { ownerId: 'o1' }, 'appearance.theme'), 'settings/invalid-state');
});

test('V6.2 settings: validateSettingsState reports shape, id, scope, value and ceiling errors without throwing', () => {
  let good = createSettingsState();
  good = set(good, 'appearance.theme', 'owner', 'o1', 'dark');
  good = set(good, 'general.experienceMode', 'workspace', 'w1', 'command');
  good = set(good, 'queue.maxConcurrency', 'project', 'p1', 8);
  assert.deepEqual(validateSettingsState(good), { valid: true, errors: [] });

  assert.equal(validateSettingsState(null).valid, false);
  assert.equal(validateSettingsState([]).valid, false);
  const broken = {
    schemaVersion: 99,
    owner: { o1: { 'appearance.theme': 'neon', 'not.a.setting': true } },
    workspace: { w1: { 'general.language': 'ar' } },
    project: 'not-an-object',
    extra: true,
  };
  const result = validateSettingsState(broken);
  assert.equal(result.valid, false);
  const codes = result.errors.map((error) => error.code);
  for (const code of ['settings/invalid-state', 'settings/unknown-setting', 'settings/invalid-value', 'settings/scope-not-allowed']) {
    assert.ok(codes.includes(code), `expected ${code} in ${codes.join(', ')}`);
  }
  assert.ok(result.errors.some((error) => error.path === 'workspace.w1.general.language' && error.scope === 'workspace'));
  assert.ok(result.errors.some((error) => error.path === 'owner.o1.not.a.setting'));

  const elevated = { ...createSettingsState(), owner: { o1: { 'usage.allowPaidApis': true } } };
  const elevatedResult = validateSettingsState(elevated);
  assert.equal(elevatedResult.valid, false);
  assert.ok(elevatedResult.errors.some((error) => error.code === 'settings/elevation-not-allowed'));
  assert.equal(elevatedResult.errors.find((error) => error.code === 'settings/elevation-not-allowed').path, 'owner.o1.usage.allowPaidApis');
});

test('V6.2 settings: clear/reset helpers cover one layer, one scope, one setting and everything', () => {
  let state = createSettingsState();
  state = set(state, 'general.experienceMode', 'owner', 'o1', 'professional');
  state = set(state, 'general.language', 'owner', 'o1', 'ar');
  state = set(state, 'appearance.theme', 'owner', 'o1', 'dark');
  state = set(state, 'general.experienceMode', 'workspace', 'w1', 'command');
  state = set(state, 'queue.autoRecovery', 'workspace', 'w1', false);
  state = set(state, 'general.experienceMode', 'workspace', 'w2', 'simple');
  state = set(state, 'general.experienceMode', 'project', 'p1', 'simple');
  state = set(state, 'chat.sendOnEnter', 'project', 'p1', false);

  const afterClear = clearScopedValue(state, { settingId: 'general.experienceMode', scope: 'project', scopeId: 'p1' });
  assert.equal(get(afterClear, 'general.experienceMode', 'project', 'p1'), undefined);
  assert.equal(get(afterClear, 'chat.sendOnEnter', 'project', 'p1'), false, 'sibling setting survives');
  let detail = resolveEffectiveSetting(afterClear, { ownerId: 'o1', workspaceId: 'w1', projectId: 'p1' }, 'general.experienceMode');
  assert.equal(detail.value, 'command');
  assert.equal(detail.source.scope, 'workspace');
  assert.equal(detail.source.scopeId, 'w1');

  const oneLayer = resetSetting(state, { settingId: 'general.experienceMode', scope: 'workspace', scopeId: 'w1' });
  assert.equal(get(oneLayer, 'general.experienceMode', 'workspace', 'w1'), undefined);
  assert.equal(get(oneLayer, 'general.experienceMode', 'workspace', 'w2'), 'simple');
  assert.equal(get(oneLayer, 'general.experienceMode', 'owner', 'o1'), 'professional');
  assert.equal(get(oneLayer, 'queue.autoRecovery', 'workspace', 'w1'), false);

  const oneScope = resetSetting(state, { settingId: 'general.experienceMode', scope: 'workspace' });
  assert.equal(get(oneScope, 'general.experienceMode', 'workspace', 'w1'), undefined);
  assert.equal(get(oneScope, 'general.experienceMode', 'workspace', 'w2'), undefined);
  assert.equal(get(oneScope, 'general.experienceMode', 'owner', 'o1'), 'professional');
  assert.equal(get(oneScope, 'general.experienceMode', 'project', 'p1'), 'simple');
  assert.equal(get(oneScope, 'queue.autoRecovery', 'workspace', 'w1'), false);

  const allLayers = resetSetting(state, { settingId: 'general.experienceMode' });
  assert.equal(get(allLayers, 'general.experienceMode', 'owner', 'o1'), undefined);
  assert.equal(get(allLayers, 'general.experienceMode', 'workspace', 'w1'), undefined);
  assert.equal(get(allLayers, 'general.experienceMode', 'project', 'p1'), undefined);
  assert.equal(get(allLayers, 'general.language', 'owner', 'o1'), 'ar');
  assert.equal(get(allLayers, 'chat.sendOnEnter', 'project', 'p1'), false);
  throwsCode(() => resetSetting(state, { settingId: 'general.experienceMode', scopeId: 'w1' }), 'settings/invalid-scope');
  throwsCode(() => resetSetting(state, { settingId: 'not.a.setting' }), 'settings/unknown-setting');

  const noP1 = resetScope(state, { scope: 'project', scopeId: 'p1' });
  assert.deepEqual(noP1.project, {});
  assert.equal(get(noP1, 'general.language', 'owner', 'o1'), 'ar');
  assert.equal(get(noP1, 'general.experienceMode', 'workspace', 'w1'), 'command');
  const noWorkspace = resetScope(state, { scope: 'workspace' });
  assert.deepEqual(noWorkspace.workspace, {});
  assert.equal(get(noWorkspace, 'general.experienceMode', 'owner', 'o1'), 'professional');
  assert.equal(get(noWorkspace, 'chat.sendOnEnter', 'project', 'p1'), false);
  throwsCode(() => resetScope(state, { scope: 'device' }), 'settings/invalid-scope');
  throwsCode(() => resetScope(state), 'settings/invalid-scope');

  const fresh = resetAllSettings(state);
  assert.deepEqual(fresh, createSettingsState());
  assert.notEqual(fresh, state);
  assert.equal(get(state, 'general.language', 'owner', 'o1'), 'ar', 'resetAll does not mutate the original');
});

test('V6.2 settings: deep links build, parse and validate canonical targets', () => {
  assert.equal(buildSettingsHash(), '#settings');
  assert.equal(buildSettingsHash({ sectionId: 'theme' }), '#settings/appearance-accessibility');
  assert.equal(buildSettingsHash({ settingId: 'Theme' }), '#settings/appearance-accessibility/appearance.theme');
  assert.equal(buildSettingsHash({ sectionId: 'appearance-accessibility', settingId: 'appearance.theme' }), '#settings/appearance-accessibility/appearance.theme');
  assert.equal(buildSettingsDeepLink({ sectionId: 'usage-costs' }), '/v3#settings/usage-costs');
  assert.equal(buildSettingsDeepLink({ settingId: 'appearance.theme', basePath: '/app/' }), '/app#settings/appearance-accessibility/appearance.theme');
  assert.equal(buildSettingsDeepLink({ basePath: '' }), '#settings');

  throwsCode(() => buildSettingsHash({ sectionId: 'nope' }), 'settings/unknown-section');
  throwsCode(() => buildSettingsHash({ settingId: 'nope' }), 'settings/unknown-setting');
  throwsCode(() => buildSettingsHash({ sectionId: 'usage-costs', settingId: 'appearance.theme' }), 'settings/section-mismatch');
  throwsCode(() => buildSettingsDeepLink({ basePath: 'v3' }), 'settings/invalid-deep-link');

  const targets = [
    { sectionId: null, settingId: null },
    { sectionId: 'appearance-accessibility', settingId: null },
    { sectionId: 'appearance-accessibility', settingId: 'appearance.theme' },
    { sectionId: 'permissions-privacy-security', settingId: 'permissions.mode' },
  ];
  for (const target of targets) {
    const hash = buildSettingsHash(target);
    const parsed = parseSettingsDeepLink(hash);
    assert.equal(parsed.valid, true, hash);
    assert.equal(parsed.error, null);
    assert.equal(parsed.hash, hash);
    assert.equal(parsed.sectionId, target.sectionId);
    assert.equal(parsed.settingId, target.settingId);
  }
  const fromUrl = parseSettingsDeepLink('https://example.local/v3#settings/appearance-accessibility/appearance.theme');
  assert.deepEqual(fromUrl, { valid: true, error: null, sectionId: 'appearance-accessibility', settingId: 'appearance.theme', hash: '#settings/appearance-accessibility/appearance.theme' });
  assert.equal(parseSettingsDeepLink('settings/appearance-accessibility').hash, '#settings/appearance-accessibility');
  assert.equal(parseSettingsDeepLink('#settings/appearance-accessibility').valid, true);
  assert.equal(parseSettingsDeepLink('#settings/appearance-accessibility/appearance%2Etheme').settingId, 'appearance.theme');
  assert.equal(parseSettingsDeepLink('#settings/appearance.theme').settingId, 'appearance.theme', 'bare setting id convenience');
  assert.equal(parseSettingsDeepLink('#settings?section=usage-costs&setting=usage.additionalSpendUsd').sectionId, 'usage-costs');
  assert.equal(parseSettingsDeepLink('#settings?setting=appearance.theme').hash, '#settings/appearance-accessibility/appearance.theme');
  assert.equal(parseSettingsDeepLink('#settings/appearance-accessibility?setting=appearance.theme').settingId, 'appearance.theme');

  assert.equal(parseSettingsDeepLink(null), null);
  assert.equal(parseSettingsDeepLink(42), null);
  assert.equal(parseSettingsDeepLink(''), null);
  assert.equal(parseSettingsDeepLink('#backlog'), null);
  assert.equal(parseSettingsDeepLink('/v3#settingsx'), null);
  assert.deepEqual(parseSettingsDeepLink('#settings/nope'), { valid: false, error: 'settings/unknown-section', sectionId: null, settingId: null, hash: null });
  assert.deepEqual(parseSettingsDeepLink('#settings/appearance-accessibility/nope'), { valid: false, error: 'settings/unknown-setting', sectionId: null, settingId: null, hash: null });
  assert.deepEqual(parseSettingsDeepLink('#settings/usage-costs/appearance.theme'), { valid: false, error: 'settings/section-mismatch', sectionId: 'usage-costs', settingId: 'appearance.theme', hash: null });
  assert.equal(parseSettingsDeepLink('#settings/a/b/c').error, 'settings/invalid-deep-link');
  assert.equal(parseSettingsDeepLink('#settings?section=usage-costs&setting=appearance.theme').error, 'settings/section-mismatch');
  assert.equal(parseSettingsDeepLink('#settings/appearance-accessibility?section=usage-costs').error, 'settings/invalid-deep-link');
});

test('V6.2 settings: legacy links migrate pass-through anchors and slash commands to canonical targets', () => {
  const expectations = new Map([
    ['/classic#settings', 'integrations-plugins'],
    ['/classic#cost', 'usage-costs'],
    ['/classic#models', 'ai-models-agents'],
    ['/classic#integrations', 'integrations-plugins'],
    ['/classic#fleet', 'remote-control-devices'],
    ['/classic#workforce', 'ai-models-agents'],
    ['/classic#compose', 'chat-composer'],
    ['/status', null],
    ['/cost', 'usage-costs'],
  ]);
  for (const link of SETTINGS_LEGACY_LINKS) assert.ok(expectations.has(link.from), link.from);
  for (const [from, sectionId] of expectations) {
    const resolved = resolveLegacySettingsLink(from);
    assert.equal(resolved.matched, true, from);
    assert.equal(resolved.from, from);
    assert.equal(resolved.sectionId, sectionId);
    assert.equal(resolved.settingId, null);
    const parsed = parseSettingsDeepLink(resolved.hash);
    assert.equal(parsed.valid, true, from);
    assert.equal(parsed.sectionId, sectionId);
  }
  assert.equal(resolveLegacySettingsLink('/classic#settings').reason.includes('no #settings tab'), true);
  assert.equal(resolveLegacySettingsLink('https://host.local/classic#cost').sectionId, 'usage-costs');
  assert.equal(resolveLegacySettingsLink('#cost').sectionId, 'usage-costs');
  assert.equal(resolveLegacySettingsLink('#models').sectionId, 'ai-models-agents');
  assert.equal(resolveLegacySettingsLink('/status').hash, '#settings');
  assert.equal(resolveLegacySettingsLink('#settings'), null, 'canonical settings root is not hijacked by a legacy alias');
  assert.equal(resolveLegacySettingsLink('/classic#nope'), null);
  assert.equal(resolveLegacySettingsLink(null), null);
  assert.equal(resolveLegacySettingsLink(''), null);
});

test('V6.2 settings: visible-control inventory records current/proposed/rationale/redundant for every found control', () => {
  const requiredIds = [
    'v3.settings.theme', 'v3.settings.language', 'v3.settings.diagnose', 'v3.settings.experience-mode',
    'v3.settings.workspace-readout', 'v3.settings.classic-link', 'v3.settings.providers-devices-link',
    'v3.settings.cost-link', 'v3.settings.data-privacy-copy', 'v3.settings.permissions-badge',
    'v3.settings.permissions-revoke', 'v3.settings.local-models-sync', 'v3.settings.pwa-install',
    'v3.settings.owner-report', 'v3.settings.build', 'v3.settings.mode-permission-guide',
    'v3.quick.theme', 'v3.quick.experience-mode', 'v3.quick.project-switcher', 'v3.quick.composer-execution-mode',
    'v3.quick.composer-model', 'v3.quick.composer-permission-mode', 'v3.quick.composer-permission-revoke',
    'v3.quick.composer-queue-mode', 'v3.quick.sidebar-collapse', 'v3.quick.primary-tabs', 'v3.quick.remote-relay',
    'v3.quick.remote-pairing', 'v3.quick.remote-device-revoke', 'shell.classic-theme', 'shell.models-tab',
    'shell.integrations-agent-discovery', 'shell.integrations-providers', 'shell.integrations-remote',
    'shell.integrations-storage', 'shell.fleet-devices', 'shell.cost-tab', 'shell.workforce-defaults',
    'shell.outcomes-notifications',
  ];
  assert.deepEqual(SETTINGS_CONTROLS.map((control) => control.id), requiredIds);
  assert.equal(new Set(requiredIds).size, SETTINGS_CONTROLS.length);
  for (const control of SETTINGS_CONTROLS) {
    for (const field of ['source', 'label', 'current', 'proposed', 'rationale', 'redundant']) {
      assert.equal(typeof control[field], 'string', `${control.id}.${field}`);
      assert.ok(control[field].trim().length > 0, `${control.id}.${field} is non-empty`);
    }
    assert.ok(getSection(control.sectionId), `${control.id} target section exists`);
    if (control.settingId) {
      const definition = getSetting(control.settingId);
      assert.ok(definition, `${control.id} target setting exists`);
      assert.equal(definition.sectionId, control.sectionId);
    }
  }
  assert.ok(SETTINGS_CONTROLS.some((control) => control.disposition === 'retire' && control.id === 'shell.classic-theme'));
  assert.ok(SETTINGS_CONTROLS.some((control) => control.disposition === 'unify' && control.id === 'v3.quick.composer-permission-revoke'));
  assert.ok(SETTINGS_CONTROLS.some((control) => control.disposition === 'split' && control.id === 'v3.settings.mode-permission-guide'));
  assert.ok(SETTINGS_CONTROLS.some((control) => control.id === 'v3.settings.providers-devices-link' && control.current.includes('no #settings tab')));
  assert.match(SETTINGS_CONTROLS.find((control) => control.id === 'v3.settings.diagnose').label, /Diagnose Vanthor$/);
  assert.match(SETTINGS_CONTROLS.find((control) => control.id === 'v3.settings.pwa-install').label, /Install Vanthor/);
  for (const control of SETTINGS_CONTROLS) assert.doesNotMatch(control.label, /\bShall\b/, `${control.id} label uses the canonical brand name`);
});
