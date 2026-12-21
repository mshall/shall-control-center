import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SHORTCUT_COMMANDS, SHORTCUT_COMMAND_IDS, SHORTCUT_CATEGORIES, SHORTCUT_SCOPES, PLATFORMS,
  SHORTCUT_KEYMAP_FORMAT, SHORTCUT_KEYMAP_VERSION, SHORTCUT_PREFERENCES_FORMAT, SHORTCUT_PREFERENCES_VERSION,
  SHORTCUT_STATE_FORMAT, SHORTCUT_CHEATSHEET_FORMAT, SHORTCUT_PREFERENCES_KEY, DEFAULT_DEVICE_ID, RESERVED_COMBOS,
  ShortcutRegistry, ShortcutRegistryError, createShortcutRegistry,
  platformFromUserAgent, normalizePlatform, detectPlatform, buildActiveScopes,
  validateCombo, normalizeCombo, resolveCombo, formatCombo, eventToCombo, isReservedCombo,
  createShortcutPreferences, validateShortcutPreferences, listDeviceOverrides, getDeviceOverrides,
  setDeviceOverrides, removeDeviceOverrides, registryForDevice, saveRegistryForDevice,
  serializePreferences, deserializePreferences, createShortcutPreferencesStore,
} from '../src/shortcuts.js';

const fresh = (platform = 'mac', extra = {}) => new ShortcutRegistry({ platform, ...extra });
const command = (registry, id) => registry.getCommand(id);
const commandIdsIn = (sheet) => sheet.sections.flatMap((section) => section.commands.map((entry) => entry.id));
const errorsOnly = (conflicts) => conflicts.filter((conflict) => conflict.severity === 'error');

// ---------------------------------------------------------------------------
// Catalog + defaults
// ---------------------------------------------------------------------------

test('V6.2 shortcuts catalog: stable unique ids, known categories/scopes, frozen definitions', () => {
  assert.ok(SHORTCUT_COMMANDS.length >= 20);
  assert.equal(new Set(SHORTCUT_COMMAND_IDS).size, SHORTCUT_COMMANDS.length);
  assert.deepEqual(SHORTCUT_COMMAND_IDS, SHORTCUT_COMMANDS.map((entry) => entry.id));
  assert.ok(Object.isFrozen(SHORTCUT_COMMANDS));
  assert.ok(Object.isFrozen(SHORTCUT_COMMANDS[0]));
  assert.ok(Object.isFrozen(SHORTCUT_COMMANDS[0].keywords));
  assert.throws(() => { SHORTCUT_COMMANDS[0].id = 'renamed'; }, TypeError);

  const categoryIds = new Set(SHORTCUT_CATEGORIES.map((entry) => entry.id));
  assert.equal(new Set(categoryIds).size, SHORTCUT_CATEGORIES.length);
  for (const definition of SHORTCUT_COMMANDS) {
    assert.equal(typeof definition.id, 'string');
    assert.equal(typeof definition.title, 'string');
    assert.equal(typeof definition.description, 'string');
    assert.ok(categoryIds.has(definition.category), `unknown category ${definition.category}`);
    assert.ok(SHORTCUT_SCOPES[definition.scope], `unknown scope ${definition.scope}`);
    assert.equal(typeof definition.defaultBinding, 'string');
    assert.equal(typeof definition.allowInInput, 'boolean');
    assert.equal(typeof definition.allowInModal, 'boolean');
    for (const platform of PLATFORMS) {
      const validation = validateCombo(definition.defaultBinding, { platform, scope: definition.scope });
      assert.equal(validation.ok, true, `${platform} ${definition.id}: ${validation.errors.join('; ')}`);
    }
  }
  // Required command families are present with their stable ids.
  for (const id of [
    'palette.open', 'palette.close', 'search.open', 'shortcuts.show', 'modal.close',
    'view.chat', 'view.code', 'view.gameStudio', 'sidebar.toggle', 'theme.toggle',
    'chat.new', 'composer.focus', 'composer.submit', 'composer.newline', 'chat.stop',
    'editor.save', 'editor.run', 'editor.find', 'game.play', 'game.pause', 'game.restart',
  ]) assert.ok(SHORTCUT_COMMAND_IDS.includes(id), `missing command ${id}`);
});

test('V6.2 shortcuts defaults are conflict-free on every platform, with Mod resolved per platform', () => {
  for (const platform of PLATFORMS) {
    const registry = fresh(platform);
    assert.equal(registry.platform, platform);
    assert.equal(registry.deviceId, null);
    assert.deepEqual(registry.detectConflicts(), [], `${platform} default conflicts`);
    assert.deepEqual(registry.getOverrides(), {});
    assert.equal(registry.exportKeymap().platform, platform);
    assert.equal(Object.keys(registry.exportKeymap().bindings).length, SHORTCUT_COMMANDS.length);
    assert.deepEqual(registry.exportKeymap().disabled, []);
    for (const definition of SHORTCUT_COMMANDS) {
      const record = command(registry, definition.id);
      assert.equal(record.binding, definition.defaultBinding);
      assert.equal(record.enabled, true);
      assert.equal(record.bound, true);
      assert.equal(record.customized, false);
      assert.equal(record.isDefault, true);
    }
  }
  assert.equal(resolveCombo('Mod+K', 'mac'), 'Meta+K');
  assert.equal(resolveCombo('Mod+K', 'windows'), 'Control+K');
  assert.equal(resolveCombo('Mod+K', 'linux'), 'Control+K');
  assert.equal(resolveCombo('Mod+K', 'other'), 'Control+K');
  assert.equal(resolveCombo('Mod+Shift+P', 'mac'), 'Meta+Shift+P');
  assert.equal(resolveCombo('Mod+Shift+P', 'windows'), 'Control+Shift+P');
  // Unmodified Control (mac) and Meta (non-mac) stay distinct from Mod.
  assert.equal(resolveCombo('Control+K', 'mac'), 'Control+K');
  assert.equal(resolveCombo('Meta+K', 'windows'), 'Meta+K');
  assert.equal(command(fresh('mac'), 'palette.open').resolved, 'Meta+K');
  assert.equal(command(fresh('windows'), 'palette.open').resolved, 'Control+K');
});

test('V6.2 shortcuts: defaults never collide with reserved combos', () => {
  for (const platform of PLATFORMS) {
    const registry = fresh(platform);
    for (const definition of SHORTCUT_COMMANDS) {
      assert.equal(isReservedCombo(definition.defaultBinding, platform), false, `${platform} ${definition.id} is reserved`);
    }
    assert.equal(registry.detectConflicts().length, 0);
    assert.ok(RESERVED_COMBOS[platform].length > 0);
    assert.ok(Object.isFrozen(RESERVED_COMBOS[platform]));
  }
  assert.equal(isReservedCombo('Mod+T', 'mac'), true);
  assert.equal(isReservedCombo('Mod+T', 'windows'), true);
  assert.equal(isReservedCombo('Control+W', 'windows'), true); // Control is Mod on windows
  assert.equal(isReservedCombo('Control+W', 'mac'), false); // plain Control is not Mod on mac
  assert.equal(isReservedCombo('Mod+S', 'mac'), false); // apps commonly intercept save
  assert.equal(isReservedCombo('not a combo', 'mac'), false);
  assert.equal(isReservedCombo('Super+L', 'linux'), true);
  assert.equal(isReservedCombo('F11', 'mac'), false);
});

// ---------------------------------------------------------------------------
// Combo parsing / validation / formatting
// ---------------------------------------------------------------------------

test('V6.2 shortcuts: combo validation accepts aliases, normalizes portable form and rejects garbage', () => {
  assert.equal(normalizeCombo('cmd+shift+p', { platform: 'mac' }), 'Mod+Shift+P');
  assert.equal(normalizeCombo('  ctrl + k  ', { platform: 'windows' }), 'Mod+K');
  assert.equal(normalizeCombo('control+k', { platform: 'mac' }), 'Control+K');
  assert.equal(normalizeCombo('meta+k', { platform: 'windows' }), 'Meta+K');
  assert.equal(normalizeCombo('esc', { platform: 'mac' }), 'Escape');
  assert.equal(normalizeCombo('return', { platform: 'mac' }), 'Enter');
  assert.equal(normalizeCombo('arrowup', { platform: 'mac' }), 'ArrowUp');
  assert.equal(normalizeCombo('option+shift+f1', { platform: 'mac' }), 'Alt+Shift+F1');
  assert.equal(normalizeCombo('plus', { platform: 'mac' }), 'Plus');
  assert.equal(normalizeCombo('Mod+comma', { platform: 'mac' }), 'Mod+,');
  assert.equal(normalizeCombo('Mod+Shift+Slash', { platform: 'mac' }), 'Mod+Shift+/');

  const invalid = [
    ['', 'empty'], ['   ', 'empty'], ['Mod', 'non-modifier key'], ['Mod+A+B', 'more than one'],
    ['Mod++', 'empty token'], ['?', 'shifted key'], ['Hyper+K', 'Unknown key'], ['Mod+Banana', 'Unknown key'],
    [123, 'must be a string'], [null, 'must be a string'], ['Mod+Ctrl+K', 'repeats'],
  ];
  for (const [combo, fragment] of invalid) {
    const result = validateCombo(combo, { platform: 'windows' });
    assert.equal(result.ok, false, JSON.stringify(combo));
    assert.ok(result.errors.some((error) => error.includes(fragment)), `${JSON.stringify(combo)} → ${result.errors.join(' | ')}`);
  }
  // Mod is Control on windows, so Mod+Control is redundant there but fine on mac.
  assert.equal(validateCombo('Mod+Control+K', { platform: 'windows' }).ok, false);
  assert.equal(validateCombo('Mod+Control+K', { platform: 'mac' }).ok, true);
  assert.throws(() => normalizeCombo('Mod'), (error) => error instanceof ShortcutRegistryError && error.code === 'invalid-combo');
  assert.throws(() => resolveCombo('Mod++', 'mac'), (error) => error.code === 'invalid-combo');
  assert.throws(() => formatCombo('???', 'mac'), (error) => error.code === 'invalid-combo');
});

test('V6.2 shortcuts: scope-aware validation blocks bare/global typing keys but allows contextual keys', () => {
  assert.equal(validateCombo('K', { platform: 'mac' }).ok, true); // syntax only
  assert.equal(validateCombo('K', { platform: 'mac', scope: 'global' }).ok, false);
  assert.equal(validateCombo('Escape', { platform: 'mac', scope: 'global' }).ok, false);
  assert.equal(validateCombo('Shift+A', { platform: 'mac', scope: 'global' }).ok, false);
  assert.equal(validateCombo('Escape', { platform: 'mac', scope: 'modal' }).ok, true);
  assert.equal(validateCombo('K', { platform: 'mac', scope: 'composer' }).ok, false);
  assert.equal(validateCombo('Shift+K', { platform: 'mac', scope: 'composer' }).ok, false);
  assert.equal(validateCombo('Enter', { platform: 'mac', scope: 'composer' }).ok, true);
  assert.equal(validateCombo('Shift+Enter', { platform: 'mac', scope: 'composer' }).ok, true);
  assert.equal(validateCombo('F1', { platform: 'mac', scope: 'composer' }).ok, true);
  assert.equal(validateCombo('Mod+K', { platform: 'mac', scope: 'global' }).ok, true);
  assert.equal(validateCombo('Mod+K', { platform: 'mac', scope: 'nope' }).ok, false);
  assert.equal(validateCombo('Mod+K', { platform: 'plan9' }).ok, false);
  // Combo validation output is normalized + resolved.
  const parsed = validateCombo('ctrl+shift+p', { platform: 'linux' });
  assert.deepEqual(parsed.modifiers, ['Mod', 'Shift']);
  assert.deepEqual(parsed.resolvedModifiers, ['Control', 'Shift']);
  assert.equal(parsed.combo, 'Mod+Shift+P');
  assert.equal(parsed.resolved, 'Control+Shift+P');
  assert.equal(parsed.key, 'P');
});

test('V6.2 shortcuts: display formatting (mac symbols + platform text) and DOM-like event conversion', () => {
  assert.equal(formatCombo('Mod+Shift+P', { platform: 'mac' }), 'Cmd+Shift+P');
  assert.equal(formatCombo('Mod+Shift+P', { platform: 'mac', style: 'symbols' }), '⇧⌘P');
  assert.equal(formatCombo('Mod+Shift+P', { platform: 'mac', style: 'display' }), '⇧⌘P');
  assert.equal(formatCombo('Mod+Shift+P', { platform: 'windows' }), 'Ctrl+Shift+P');
  assert.equal(formatCombo('Mod+Shift+P', { platform: 'windows', style: 'symbols' }), 'Ctrl+Shift+P');
  assert.equal(formatCombo('Mod+Alt+T', { platform: 'mac' }), 'Cmd+Option+T');
  assert.equal(formatCombo('Mod+Enter', { platform: 'mac', style: 'symbols' }), '⌘↩');
  assert.equal(formatCombo('Shift+Enter', { platform: 'mac' }), 'Shift+Enter');
  assert.equal(formatCombo('Mod+Plus', { platform: 'mac' }), 'Cmd++');
  assert.equal(formatCombo('Alt+ArrowLeft', { platform: 'windows' }), 'Alt+ArrowLeft');

  assert.equal(eventToCombo({ key: 'k', metaKey: true }, { platform: 'mac' }), 'Mod+K');
  assert.equal(eventToCombo({ key: 'k', ctrlKey: true }, { platform: 'windows' }), 'Mod+K');
  assert.equal(eventToCombo({ key: 'K', metaKey: true, shiftKey: true }, { platform: 'mac' }), 'Mod+Shift+K');
  assert.equal(eventToCombo({ key: 'Enter', metaKey: true }, { platform: 'mac' }), 'Mod+Enter');
  assert.equal(eventToCombo({ key: 'Escape', shiftKey: true }, { platform: 'mac' }), 'Shift+Escape');
  assert.equal(eventToCombo({ key: '?', shiftKey: true, metaKey: true }, { platform: 'mac' }), 'Mod+Shift+/');
  assert.equal(eventToCombo({ key: ' ', metaKey: true }, { platform: 'mac' }), 'Mod+Space');
  assert.equal(eventToCombo({ key: 'Control', ctrlKey: true }, { platform: 'mac' }), null);
  assert.equal(eventToCombo({ key: 'Shift', shiftKey: true }, { platform: 'mac' }), null);
  assert.equal(eventToCombo({ key: 'Dead' }, { platform: 'mac' }), null);
  assert.equal(eventToCombo({ key: 'k', metaKey: true, isComposing: true }, { platform: 'mac' }), null);
  assert.equal(eventToCombo(null), null);
  // Layout fallback through event.code when key is unmapped.
  assert.equal(eventToCombo({ key: 'й', code: 'KeyQ', metaKey: true }, { platform: 'mac' }), 'Mod+Q');
  assert.equal(eventToCombo({ key: 'Process', code: 'KeyQ', metaKey: true }, { platform: 'mac' }), null);
});

test('V6.2 shortcuts: platform detection helpers are pure and tolerant', () => {
  assert.equal(platformFromUserAgent('MacIntel'), 'mac');
  assert.equal(platformFromUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), 'mac');
  assert.equal(platformFromUserAgent('Win32'), 'windows');
  assert.equal(platformFromUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'windows');
  assert.equal(platformFromUserAgent('Mozilla/5.0 (X11; Linux x86_64)'), 'linux');
  assert.equal(platformFromUserAgent('CrOS x86_64'), 'linux');
  assert.equal(platformFromUserAgent(''), 'other');
  assert.equal(normalizePlatform('darwin'), 'mac');
  assert.equal(normalizePlatform('win32'), 'windows');
  assert.equal(normalizePlatform('linux'), 'linux');
  assert.equal(normalizePlatform(undefined), 'other');
  assert.equal(normalizePlatform('plan9'), null);
  assert.ok(PLATFORMS.includes(detectPlatform()));
  assert.deepEqual(buildActiveScopes(), ['global']);
  assert.deepEqual(buildActiveScopes({ focus: 'composer' }), ['composer', 'global']);
  // An open overlay owns the keyboard layer; the page focus scope steps out.
  assert.deepEqual(buildActiveScopes({ focus: 'composer', modalOpen: true }), ['modal', 'global']);
  assert.deepEqual(buildActiveScopes({ focus: 'editor', paletteOpen: true }), ['palette', 'global']);
  assert.deepEqual(buildActiveScopes({ focus: 'game', modalOpen: true, paletteOpen: true }), ['palette', 'global']);
});

// ---------------------------------------------------------------------------
// Scopes, focus priority, editable/modal guards
// ---------------------------------------------------------------------------

test('V6.2 shortcuts: resolve picks the highest-priority active scope and the right backend command', () => {
  const registry = fresh('mac');
  assert.equal(registry.resolve('Mod+Enter', { scopes: ['composer', 'global'] }).commandId, 'composer.submit');
  assert.equal(registry.resolve('Mod+Enter', { scopes: ['editor', 'global'] }).commandId, 'editor.run');
  assert.equal(registry.resolve('Mod+Enter', { scopes: ['game', 'global'] }).commandId, 'game.play');
  const outside = registry.resolve('Mod+Enter', { scopes: ['global'] });
  assert.equal(outside.matched, false);
  assert.equal(outside.reason, 'no-match');

  const composer = registry.resolve('Escape', { scopes: ['composer', 'global'] });
  assert.equal(composer.commandId, 'chat.stop');
  const modal = registry.resolve('Escape', { scopes: ['modal', 'global'] });
  assert.equal(modal.commandId, 'modal.close');
  assert.equal(modal.scope, 'modal');

  // Both palette.close (priority 50) and chat.stop (priority 30) are eligible in
  // this stack; priority decides, and the loser is reported as an alternative.
  const palette = registry.resolve('Escape', { scopes: ['palette', 'composer', 'global'] });
  assert.equal(palette.commandId, 'palette.close');
  assert.deepEqual(palette.alternatives, [{ commandId: 'chat.stop', scope: 'composer' }]);
  assert.equal(palette.display, '⎋');
  assert.equal(palette.matched, true);
  assert.equal(palette.scope, 'palette');
  assert.equal(palette.command.title, 'Close command palette');

  // Event objects resolve exactly like combo strings.
  const event = registry.resolve({ key: 'k', metaKey: true }, { scopes: ['global'] });
  assert.equal(event.commandId, 'palette.open');
  assert.equal(event.binding, 'Mod+K');
  assert.equal(event.resolved, 'Meta+K');
  assert.equal(event.display, '⌘K');
  const windowsEvent = fresh('windows').resolve({ key: 'k', ctrlKey: true }, { scopes: ['global'] });
  assert.equal(windowsEvent.commandId, 'palette.open');
  assert.equal(windowsEvent.resolved, 'Control+K');

  assert.equal(registry.resolve('Escape', { scopes: ['bogus', 'composer'] }).commandId, 'chat.stop'); // unknown scopes ignored, global implied
  assert.equal(registry.resolve('nonsense').reason, 'invalid-combo');
  assert.equal(registry.resolve(null).reason, 'invalid-input');
  assert.equal(registry.resolve({ key: 'Shift', shiftKey: true }).reason, 'unmapped-event');
});

test('V6.2 shortcuts: editable focus and open dialogs suppress commands that opt out', () => {
  const registry = fresh('mac');
  // palette.open allows typing contexts, sidebar.toggle does not.
  assert.equal(registry.resolve('Mod+K', { scopes: ['composer', 'global'], editable: true }).commandId, 'palette.open');
  const blocked = registry.resolve('Mod+B', { scopes: ['composer', 'global'], editable: true });
  assert.equal(blocked.matched, false);
  assert.equal(blocked.reason, 'suppressed');
  assert.deepEqual(blocked.suppressed, [{ commandId: 'sidebar.toggle', reason: 'editable' }]);
  assert.equal(registry.resolve('Mod+B', { scopes: ['composer', 'global'], editable: false }).commandId, 'sidebar.toggle');

  // With a dialog open, allowInModal:false commands are suppressed, others still fire.
  const modalSuppressed = registry.resolve('Mod+K', { scopes: ['modal', 'global'] });
  assert.equal(modalSuppressed.matched, false);
  assert.equal(modalSuppressed.reason, 'suppressed');
  assert.deepEqual(modalSuppressed.suppressed, [{ commandId: 'palette.open', reason: 'modal' }]);
  assert.equal(registry.resolve('Mod+Alt+T', { scopes: ['modal', 'global'] }).commandId, 'theme.toggle');
  assert.equal(registry.resolve('Mod+Enter', { scopes: ['modal', 'composer', 'global'] }).matched, false);
  assert.equal(registry.resolve('Escape', { scopes: ['modal', 'composer', 'global'] }).commandId, 'modal.close');

  // Held-key repeats only fire commands flagged repeatable (composer.newline by default).
  const repeatedPalette = registry.resolve({ key: 'k', metaKey: true, repeat: true }, { scopes: ['global'] });
  assert.equal(repeatedPalette.matched, false);
  assert.equal(repeatedPalette.reason, 'suppressed');
  assert.deepEqual(repeatedPalette.suppressed, [{ commandId: 'palette.open', reason: 'repeat' }]);
  assert.equal(registry.resolve({ key: 'Enter', shiftKey: true, repeat: true }, { scopes: ['composer', 'global'], editable: true }).commandId, 'composer.newline');
  const repeatedSubmit = registry.resolve({ key: 'Enter', metaKey: true, repeat: true }, { scopes: ['composer', 'global'], editable: true });
  assert.equal(repeatedSubmit.matched, false);
  assert.deepEqual(repeatedSubmit.suppressed, [{ commandId: 'composer.submit', reason: 'repeat' }]);
});

test('V6.2 shortcuts: disabling falls through instead of firing and re-enabling restores', () => {
  const registry = fresh('mac');
  const disabled = registry.disable('palette.open');
  assert.equal(disabled.ok, true);
  assert.equal(disabled.changed, true);
  assert.equal(command(registry, 'palette.open').enabled, false);
  assert.equal(command(registry, 'palette.open').binding, 'Mod+K'); // remembered
  assert.equal(registry.resolve('Mod+K', { scopes: ['global'] }).matched, false);
  assert.equal(registry.disable('palette.open').changed, false);
  assert.equal(registry.enable('palette.open').ok, true);
  assert.equal(registry.resolve('Mod+K', { scopes: ['global'] }).commandId, 'palette.open');
  assert.equal(registry.toggle('palette.open').ok, true);
  assert.equal(command(registry, 'palette.open').enabled, false);
  assert.equal(registry.toggle('palette.open').ok, true);
  assert.equal(command(registry, 'palette.open').enabled, true);
});

// ---------------------------------------------------------------------------
// Reassign + conflict decisions
// ---------------------------------------------------------------------------

test('V6.2 shortcuts: reassign validation, normalization, no-op detection and live resolution', () => {
  const registry = fresh('mac');
  const result = registry.reassign('palette.open', 'cmd+j');
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.equal(command(registry, 'palette.open').binding, 'Mod+J');
  assert.equal(command(registry, 'palette.open').customized, true);
  assert.equal(command(registry, 'palette.open').resolved, 'Meta+J');
  assert.equal(registry.resolve({ key: 'j', metaKey: true }, { scopes: ['global'] }).commandId, 'palette.open');
  assert.equal(registry.resolve('Mod+K', { scopes: ['global'] }).matched, false);

  assert.equal(registry.reassign('palette.open', 'Mod+J').changed, false);
  const invalid = registry.reassign('palette.open', 'Mod');
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'invalid-combo');
  const globalBare = registry.reassign('palette.open', 'Escape');
  assert.equal(globalBare.ok, false);
  assert.equal(globalBare.code, 'invalid-combo');
  assert.ok(globalBare.errors[0].includes('Global shortcuts'));
  assert.equal(command(registry, 'palette.open').binding, 'Mod+J'); // unchanged on failure

  assert.equal(registry.reassign('nope', 'Mod+J').code, 'unknown-command');
  assert.equal(registry.disable('nope').code, 'unknown-command');
  assert.equal(registry.enable('nope').code, 'unknown-command');
  assert.equal(registry.clear('nope').code, 'unknown-command');
  assert.equal(registry.toggle('nope').code, 'unknown-command');
  assert.equal(registry.restoreCommand('nope').code, 'unknown-command');
  assert.equal(registry.restoreCategory('nope').code, 'unknown-category');

  // clear() unbinds but leaves the command enabled; restoreCommand() brings the default back.
  const cleared = registry.clear('chat.new');
  assert.equal(cleared.ok, true);
  assert.equal(cleared.changed, true);
  assert.equal(command(registry, 'chat.new').binding, null);
  assert.equal(command(registry, 'chat.new').enabled, true);
  assert.equal(command(registry, 'chat.new').bound, false);
  assert.equal(registry.resolve('Mod+Alt+N', { scopes: ['global'] }).matched, false);
  assert.equal(registry.clear('chat.new').changed, false);
  const reDefault = registry.restoreCommand('chat.new');
  assert.equal(reDefault.ok, true);
  assert.equal(command(registry, 'chat.new').binding, 'Mod+Alt+N');
});

test('V6.2 shortcuts: duplicate conflict requires replace / swap / cancel and never mutates before a decision', () => {
  const registry = fresh('mac');
  const pending = registry.reassign('search.open', 'mod+k');
  assert.equal(pending.ok, false);
  assert.equal(pending.code, 'conflict');
  assert.equal(pending.requiresDecision, true);
  assert.equal(pending.combo, 'Mod+K');
  assert.equal(pending.conflicts.length, 1);
  const conflict = pending.conflict;
  assert.equal(conflict.type, 'duplicate');
  assert.equal(conflict.severity, 'error');
  assert.equal(conflict.commandId, 'search.open');
  assert.equal(conflict.existingCommandId, 'palette.open');
  assert.equal(conflict.existingCombo, 'Mod+K');
  assert.equal(conflict.scope, 'global');
  assert.deepEqual(conflict.decisions, ['replace', 'swap', 'cancel']);
  assert.equal(conflict.id, `duplicate:search.open:palette.open:Meta+K`);
  assert.ok(conflict.message.includes('Open command palette'));
  assert.equal(command(registry, 'search.open').binding, 'Mod+Shift+F');
  assert.equal(command(registry, 'palette.open').binding, 'Mod+K');

  assert.equal(registry.reassign('search.open', 'Mod+K', { decision: 'cancel' }).code, 'cancelled');
  assert.equal(command(registry, 'search.open').binding, 'Mod+Shift+F');
  assert.equal(registry.reassign('search.open', 'Mod+K', { decision: 'explode' }).code, 'invalid-decision');
  assert.equal(command(registry, 'search.open').binding, 'Mod+Shift+F');

  const replaced = registry.reassign('search.open', 'Mod+K', { decision: 'replace' });
  assert.equal(replaced.ok, true);
  assert.equal(replaced.decision, 'replace');
  assert.deepEqual(replaced.cleared, ['palette.open']);
  assert.equal(command(registry, 'search.open').binding, 'Mod+K');
  assert.equal(command(registry, 'palette.open').binding, null);
  assert.equal(command(registry, 'palette.open').enabled, true);
  assert.equal(registry.resolve('Mod+K', { scopes: ['global'] }).commandId, 'search.open');
  assert.deepEqual(errorsOnly(registry.detectConflicts()), []);

  // Swap gives the previous owner the old binding of the new owner.
  const swapRegistry = fresh('mac');
  const swapped = swapRegistry.reassign('search.open', 'Mod+K', { decision: 'swap' });
  assert.equal(swapped.ok, true);
  assert.equal(swapped.swappedWith, 'palette.open');
  assert.equal(command(swapRegistry, 'search.open').binding, 'Mod+K');
  assert.equal(command(swapRegistry, 'palette.open').binding, 'Mod+Shift+F');
  assert.equal(swapRegistry.resolve('Mod+K', { scopes: ['global'] }).commandId, 'search.open');
  assert.equal(swapRegistry.resolve('Mod+Shift+F', { scopes: ['global'] }).commandId, 'palette.open');
  assert.deepEqual(swapRegistry.detectConflicts(), []);
});

test('V6.2 shortcuts: shift-variant overlap conflicts in the same scope, resolved by replace or swap', () => {
  const registry = fresh('mac');
  const pending = registry.reassign('editor.save', 'Mod+Shift+F');
  assert.equal(pending.code, 'conflict');
  assert.equal(pending.conflicts.length, 1);
  assert.equal(pending.conflict.type, 'overlap');
  assert.equal(pending.conflict.existingCommandId, 'editor.find');
  assert.equal(pending.conflict.existingCombo, 'Mod+F');
  assert.match(pending.conflict.message, /Shift/);
  assert.deepEqual(pending.conflict.decisions, ['replace', 'swap', 'cancel']);
  assert.equal(command(registry, 'editor.save').binding, 'Mod+S');

  const replaced = registry.reassign('editor.save', 'Mod+Shift+F', { decision: 'replace' });
  assert.equal(replaced.ok, true);
  assert.equal(command(registry, 'editor.save').binding, 'Mod+Shift+F');
  assert.equal(command(registry, 'editor.find').binding, null);
  assert.deepEqual(errorsOnly(registry.detectConflicts()), []);

  const swapRegistry = fresh('mac');
  const swapped = swapRegistry.reassign('editor.save', 'Mod+Shift+F', { decision: 'swap' });
  assert.equal(swapped.ok, true);
  assert.equal(command(swapRegistry, 'editor.save').binding, 'Mod+Shift+F');
  assert.equal(command(swapRegistry, 'editor.find').binding, 'Mod+S');
  assert.equal(swapRegistry.resolve('Mod+S', { scopes: ['editor', 'global'] }).commandId, 'editor.find');
  assert.equal(swapRegistry.resolve('Mod+Shift+F', { scopes: ['editor', 'global'] }).commandId, 'editor.save');
  assert.deepEqual(swapRegistry.detectConflicts(), []);
});

test('V6.2 shortcuts: cross-scope reuse is legitimate context, not a conflict, unless anyScope is requested', () => {
  const registry = fresh('mac');
  // Composer, editor and game all use Mod+Enter without conflicting (same-scope only).
  assert.equal(registry.detectConflicts().length, 0);
  const allowed = registry.reassign('palette.open', 'Mod+Enter');
  assert.equal(allowed.ok, true); // global Mod+Enter does not clash with scoped commands by default
  assert.equal(registry.resolve('Mod+Enter', { scopes: ['global'] }).commandId, 'palette.open');
  assert.equal(registry.resolve('Mod+Enter', { scopes: ['composer', 'global'] }).commandId, 'composer.submit');
  assert.equal(registry.resolve('Mod+Enter', { scopes: ['editor', 'global'] }).commandId, 'editor.run');
  assert.equal(registry.resolve('Mod+Enter', { scopes: ['game', 'global'] }).commandId, 'game.play');

  const strict = fresh('mac');
  const pending = strict.reassign('palette.open', 'Mod+Enter', { anyScope: true });
  assert.equal(pending.code, 'conflict');
  assert.equal(pending.conflicts.length, 3);
  assert.deepEqual(pending.conflicts.map((entry) => entry.existingCommandId).sort(), ['composer.submit', 'editor.run', 'game.play']);
  assert.equal(pending.conflicts.every((entry) => entry.type === 'duplicate'), true);
  assert.equal(strict.reassign('palette.open', 'Mod+Enter', { anyScope: true, decision: 'swap' }).code, 'invalid-decision');
  const replaced = strict.reassign('palette.open', 'Mod+Enter', { anyScope: true, decision: 'replace' });
  assert.equal(replaced.ok, true);
  assert.deepEqual(replaced.cleared.sort(), ['composer.submit', 'editor.run', 'game.play']);
  assert.equal(command(strict, 'composer.submit').binding, null);
  assert.equal(command(strict, 'editor.run').binding, null);
  assert.equal(command(strict, 'game.play').binding, null);
  assert.equal(strict.resolve('Mod+Enter', { scopes: ['composer', 'global'] }).commandId, 'palette.open');
  // anyScope still reports the default cross-scope Escape reuse, but the new binding is clean.
  assert.equal(strict.detectConflicts().filter((entry) => entry.severity === 'error').length, 0);
  assert.equal(errorsOnly(strict.findConflicts('palette.open', 'Mod+Enter', { anyScope: true })).length, 0);
  // Other pre-existing cross-scope reuse (Escape, Mod+Shift+F) is untouched by the decision.
  assert.ok(errorsOnly(strict.detectConflicts({ anyScope: true })).every((entry) => entry.commandId !== 'palette.open' && entry.existingCommandId !== 'palette.open'));
});

test('V6.2 shortcuts: reserved combos are warnings with replace/cancel only and remain usable after explicit replace', () => {
  const registry = fresh('mac');
  const pending = registry.reassign('palette.open', 'Mod+T');
  assert.equal(pending.ok, false);
  assert.equal(pending.code, 'conflict');
  assert.equal(pending.conflicts.length, 1);
  const conflict = pending.conflict;
  assert.equal(conflict.type, 'reserved');
  assert.equal(conflict.existingCommandId, null);
  assert.equal(conflict.severity, 'warning');
  assert.deepEqual(conflict.decisions, ['replace', 'cancel']);
  assert.equal(registry.reassign('palette.open', 'Mod+T', { decision: 'swap' }).code, 'invalid-decision');
  assert.equal(command(registry, 'palette.open').binding, 'Mod+K');

  const replaced = registry.reassign('palette.open', 'Mod+T', { decision: 'replace' });
  assert.equal(replaced.ok, true);
  assert.equal(command(registry, 'palette.open').binding, 'Mod+T');
  const remaining = registry.detectConflicts();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].type, 'reserved');
  assert.equal(remaining[0].severity, 'warning');
  assert.equal(errorsOnly(remaining).length, 0);
  // A state with only a reserved warning is a valid persisted keymap.
  const restored = new ShortcutRegistry({ platform: 'mac', overrides: registry.getOverrides() });
  assert.equal(command(restored, 'palette.open').binding, 'Mod+T');
  // Restore defaults removes the warning and returns the safe default.
  assert.equal(restored.restoreDefaults().ok, true);
  assert.deepEqual(restored.detectConflicts(), []);

  // Same combo is reserved on windows (Ctrl+W = Mod+W) but not as plain Control on mac.
  const windows = fresh('windows');
  const winPending = windows.reassign('palette.open', 'Ctrl+W');
  assert.equal(winPending.code, 'conflict');
  assert.equal(winPending.conflict.type, 'reserved');
  assert.equal(winPending.combo, 'Mod+W');
});

test('V6.2 shortcuts: reserved + duplicate conflicts together disable swap; replace clears the other binding', () => {
  const registry = fresh('mac');
  // Accept a reserved warning first so another command owns the same combo.
  assert.equal(registry.reassign('search.open', 'Mod+N', { decision: 'replace' }).ok, true);
  const pending = registry.reassign('palette.open', 'Mod+N');
  assert.equal(pending.code, 'conflict');
  assert.equal(pending.conflicts.length, 2);
  assert.deepEqual(pending.conflicts.map((entry) => entry.type).sort(), ['duplicate', 'reserved']);
  assert.equal(registry.reassign('palette.open', 'Mod+N', { decision: 'swap' }).code, 'invalid-decision');
  const replaced = registry.reassign('palette.open', 'Mod+N', { decision: 'replace' });
  assert.equal(replaced.ok, true);
  assert.deepEqual(replaced.cleared, ['search.open']);
  assert.equal(command(registry, 'search.open').binding, null);
  assert.equal(command(registry, 'palette.open').binding, 'Mod+N');
  assert.equal(registry.detectConflicts().length, 1); // only the accepted reserved warning remains
  assert.equal(registry.detectConflicts()[0].type, 'reserved');
});

test('V6.2 shortcuts: enabling a disabled command re-checks conflicts and accepts replace/cancel only', () => {
  const registry = fresh('mac');
  registry.disable('chat.stop');
  assert.equal(registry.clear('composer.newline').ok, true);
  assert.equal(registry.reassign('composer.newline', 'Escape').ok, true); // allowed: chat.stop is disabled
  assert.equal(registry.resolve('Escape', { scopes: ['composer', 'global'] }).commandId, 'composer.newline');

  const pending = registry.enable('chat.stop');
  assert.equal(pending.ok, false);
  assert.equal(pending.code, 'conflict');
  assert.equal(pending.conflict.type, 'duplicate');
  assert.equal(pending.conflict.existingCommandId, 'composer.newline');
  assert.equal(command(registry, 'chat.stop').enabled, false);
  assert.equal(registry.enable('chat.stop', { decision: 'swap' }).code, 'invalid-decision');
  assert.equal(registry.enable('chat.stop', { decision: 'cancel' }).code, 'cancelled');

  const enabled = registry.enable('chat.stop', { decision: 'replace' });
  assert.equal(enabled.ok, true);
  assert.equal(command(registry, 'chat.stop').enabled, true);
  assert.equal(command(registry, 'composer.newline').binding, null);
  assert.equal(registry.resolve('Escape', { scopes: ['composer', 'global'] }).commandId, 'chat.stop');
  assert.deepEqual(errorsOnly(registry.detectConflicts()), []);
});

test('V6.2 shortcuts: restoring one command uses conflict decisions and offers swap with the old binding', () => {
  const registry = fresh('mac');
  assert.equal(registry.reassign('palette.open', 'Mod+J').ok, true);
  assert.equal(registry.reassign('search.open', 'Mod+K').ok, true); // free now
  assert.equal(command(registry, 'search.open').binding, 'Mod+K');

  const pending = registry.restoreCommand('palette.open');
  assert.equal(pending.ok, false);
  assert.equal(pending.code, 'conflict');
  assert.equal(pending.combo, 'Mod+K');
  assert.equal(pending.conflict.type, 'duplicate');
  assert.equal(pending.conflict.existingCommandId, 'search.open');
  assert.equal(command(registry, 'palette.open').binding, 'Mod+J');
  assert.equal(registry.restoreCommand('palette.open', { decision: 'cancel' }).code, 'cancelled');

  const swapped = registry.restoreCommand('palette.open', { decision: 'swap' });
  assert.equal(swapped.ok, true);
  assert.equal(command(registry, 'palette.open').binding, 'Mod+K');
  assert.equal(command(registry, 'search.open').binding, 'Mod+J');
  assert.equal(registry.resolve('Mod+J', { scopes: ['global'] }).commandId, 'search.open');
  assert.deepEqual(registry.detectConflicts(), []);

  // replace hands the default combo to the restored command and unbinds the other one.
  const registry2 = fresh('mac');
  registry2.reassign('palette.open', 'Mod+J');
  registry2.reassign('search.open', 'Mod+K');
  const replaced = registry2.restoreCommand('palette.open', { decision: 'replace' });
  assert.equal(replaced.ok, true);
  assert.deepEqual(replaced.cleared, ['search.open']);
  assert.equal(command(registry2, 'palette.open').binding, 'Mod+K');
  assert.equal(command(registry2, 'search.open').binding, null);
  assert.equal(command(registry2, 'palette.open').customized, false);

  // Restoring a command with no overrides is a no-op.
  assert.equal(fresh('mac').restoreCommand('palette.open').changed, false);

  // Disabled command with a new same-scope owner: restore asks for a decision.
  const registry3 = fresh('mac');
  registry3.disable('chat.stop');
  registry3.clear('composer.newline');
  registry3.reassign('composer.newline', 'Escape');
  const restorePending = registry3.restoreCommand('chat.stop');
  assert.equal(restorePending.code, 'conflict');
  assert.equal(restorePending.conflict.existingCommandId, 'composer.newline');
  const restored = registry3.restoreCommand('chat.stop', { decision: 'replace' });
  assert.equal(restored.ok, true);
  assert.equal(command(registry3, 'chat.stop').enabled, true);
  assert.equal(command(registry3, 'chat.stop').binding, 'Escape');
  assert.equal(command(registry3, 'composer.newline').binding, null);
});

test('V6.2 shortcuts: restoreCategory restores its members and conflicts with outside bindings need replace/cancel', () => {
  const registry = fresh('mac');
  // Move a chat command and give the freed default combo to an outside (global) command.
  assert.equal(registry.clear('chat.new').ok, true);
  assert.equal(registry.reassign('palette.open', 'Mod+Alt+N').ok, true);
  assert.equal(registry.reassign('composer.focus', 'Mod+Alt+G').ok, true);

  const pending = registry.restoreCategory('chat');
  assert.equal(pending.ok, false);
  assert.equal(pending.code, 'conflict');
  assert.equal(pending.requiresDecision, true);
  assert.equal(pending.conflicts.length, 1);
  assert.equal(pending.conflicts[0].type, 'duplicate');
  assert.deepEqual([pending.conflicts[0].commandId, pending.conflicts[0].existingCommandId].sort(), ['chat.new', 'palette.open']);
  assert.equal(command(registry, 'composer.focus').binding, 'Mod+Alt+G'); // untouched on pending
  assert.equal(registry.restoreCategory('chat', { decision: 'swap' }).code, 'invalid-decision');
  assert.equal(registry.restoreCategory('chat', { decision: 'cancel' }).code, 'cancelled');
  assert.equal(command(registry, 'composer.focus').binding, 'Mod+Alt+G');

  const replaced = registry.restoreCategory('chat', { decision: 'replace' });
  assert.equal(replaced.ok, true);
  assert.deepEqual(replaced.cleared, ['palette.open']);
  for (const id of ['chat.new', 'composer.focus', 'composer.submit', 'composer.newline', 'chat.stop']) {
    const record = command(registry, id);
    assert.equal(record.binding, record.defaultBinding, id);
    assert.equal(record.enabled, true, id);
  }
  assert.equal(command(registry, 'palette.open').binding, null);
  assert.deepEqual(errorsOnly(registry.detectConflicts()), []);

  // A category with no overrides is a no-op; unknown category fails.
  assert.equal(fresh('mac').restoreCategory('game').changed, false);
  assert.equal(registry.restoreCategory('nope').code, 'unknown-category');

  // Restoring category defaults removes disables inside it but not outside it.
  const registry2 = fresh('mac');
  registry2.disable('editor.save');
  registry2.disable('game.play');
  const restored = registry2.restoreCategory('code');
  assert.equal(restored.ok, true);
  assert.equal(command(registry2, 'editor.save').enabled, true);
  assert.equal(command(registry2, 'game.play').enabled, false);
});

test('V6.2 shortcuts: restoreDefaults clears every override and returns to the pristine default keymap', () => {
  const registry = fresh('mac');
  const pristine = registry.exportKeymap();
  registry.reassign('palette.open', 'Mod+J');
  registry.clear('chat.new');
  registry.disable('theme.toggle');
  registry.reassign('editor.save', 'Mod+Alt+S');
  assert.notDeepEqual(registry.exportKeymap(), pristine);
  assert.ok(Object.keys(registry.getOverrides()).length >= 4);

  const restored = registry.restoreDefaults();
  assert.equal(restored.ok, true);
  assert.equal(restored.changed, true);
  assert.deepEqual(registry.getOverrides(), {});
  assert.deepEqual(registry.exportKeymap(), pristine);
  assert.deepEqual(registry.detectConflicts(), []);
  assert.equal(registry.restoreDefaults().changed, false);
});

// ---------------------------------------------------------------------------
// Export / import
// ---------------------------------------------------------------------------

test('V6.2 shortcuts: exportKeymap is a deterministic versioned document with every command id', () => {
  const registry = fresh('mac');
  const doc = registry.exportKeymap();
  assert.deepEqual(Object.keys(doc), ['format', 'version', 'platform', 'bindings', 'disabled']);
  assert.equal(doc.format, SHORTCUT_KEYMAP_FORMAT);
  assert.equal(doc.version, SHORTCUT_KEYMAP_VERSION);
  assert.equal(doc.platform, 'mac');
  assert.deepEqual(Object.keys(doc.bindings), [...SHORTCUT_COMMAND_IDS]);
  assert.equal(doc.bindings['palette.open'], 'Mod+K');
  assert.equal(doc.bindings['modal.close'], 'Escape');
  assert.deepEqual(doc.disabled, []);
  assert.equal('exportedAt' in doc, false);

  const stamped = registry.exportKeymap({ exportedAt: '2026-12-21T12:00:00.000Z' });
  assert.equal(stamped.exportedAt, '2026-12-21T12:00:00.000Z');
  assert.throws(() => registry.exportKeymap({ exportedAt: 'not a date' }), (error) => error.code === 'invalid-exported-at');

  registry.reassign('palette.open', 'Mod+J');
  registry.clear('chat.new');
  registry.disable('theme.toggle');
  const mutated = registry.exportKeymap();
  assert.equal(mutated.bindings['palette.open'], 'Mod+J');
  assert.equal(mutated.bindings['chat.new'], null);
  assert.deepEqual(mutated.disabled, ['theme.toggle']);
  // mutating the exported doc must not affect the registry
  mutated.bindings['palette.open'] = 'Mod+Q';
  assert.equal(command(registry, 'palette.open').binding, 'Mod+J');
  // deterministic for equal state
  assert.deepEqual(registry.exportKeymap(), mutated && registry.exportKeymap());
  assert.deepEqual(JSON.parse(JSON.stringify(registry.exportKeymap())), registry.exportKeymap());
});

test('V6.2 shortcuts: export → JSON → import roundtrip preserves bindings, disables and behavior', () => {
  const source = fresh('mac');
  source.reassign('palette.open', 'Mod+J');
  source.clear('chat.new');
  source.disable('theme.toggle');
  source.disable('editor.find');
  source.reassign('search.open', 'Mod+Shift+E');
  source.reassign('editor.save', 'Mod+Alt+S');
  const doc = source.exportKeymap();
  const payload = JSON.stringify(doc);

  const target = fresh('mac');
  const imported = target.importKeymap(JSON.parse(payload));
  assert.equal(imported.ok, true);
  assert.equal(imported.changed, true);
  assert.deepEqual(imported.warnings, []);
  assert.deepEqual(imported.unknownCommands, []);
  assert.deepEqual(target.getOverrides(), source.getOverrides());
  assert.deepEqual(target.exportKeymap(), doc);
  assert.deepEqual(target.getState().commands, source.getState().commands);
  assert.equal(target.resolve('Mod+J', { scopes: ['global'] }).commandId, 'palette.open');
  assert.equal(target.resolve('Mod+K', { scopes: ['global'] }).matched, false);
  assert.equal(target.resolve('Mod+Alt+T', { scopes: ['global'] }).matched, false);
  assert.equal(command(target, 'theme.toggle').enabled, false);
  assert.equal(command(target, 'chat.new').bound, false);

  // Importing the same keymap again is a no-op.
  const again = target.importKeymap(JSON.parse(payload));
  assert.equal(again.ok, true);
  assert.equal(again.changed, false);

  // Windows and linux roundtrip too.
  for (const platform of ['windows', 'linux', 'other']) {
    const registry = fresh(platform);
    registry.reassign('palette.open', 'Mod+Alt+P');
    registry.disable('game.restart');
    const exported = registry.exportKeymap();
    const copy = fresh(platform);
    assert.equal(copy.importKeymap(JSON.parse(JSON.stringify(exported))).ok, true);
    assert.deepEqual(copy.exportKeymap(), exported);
    assert.equal(copy.resolve('Mod+Alt+P', { scopes: ['global'] }).commandId, 'palette.open');
  }

  // Compiling a standalone registry from a keymap never touches the original.
  const compiled = ShortcutRegistry.fromKeymap(doc);
  assert.deepEqual(compiled.exportKeymap(), doc);
  assert.equal(compiled.platform, 'mac');
});

test('V6.2 shortcuts: importKeymap rejects malformed docs atomically with structured errors', () => {
  const registry = fresh('mac');
  registry.reassign('palette.open', 'Mod+J');
  const before = registry.exportKeymap();

  const notKeymap = registry.importKeymap({ hello: 'world' });
  assert.equal(notKeymap.ok, false);
  assert.equal(notKeymap.code, 'invalid-keymap');
  assert.ok(notKeymap.errors.length >= 3);

  const badFormat = registry.importKeymap({ ...before, format: 'other-format' });
  assert.equal(badFormat.code, 'invalid-keymap');
  const badVersion = registry.importKeymap({ ...before, version: 99 });
  assert.equal(badVersion.code, 'invalid-keymap');
  assert.ok(badVersion.errors.some((error) => error.includes('version')));
  assert.equal(registry.importKeymap(null).code, 'invalid-keymap');

  const malformedCombo = registry.importKeymap({ ...before, bindings: { ...before.bindings, 'search.open': 'Mod' } });
  assert.equal(malformedCombo.code, 'invalid-keymap');
  assert.ok(malformedCombo.errors.some((error) => error.includes('search.open')));

  const globalBare = registry.importKeymap({ ...before, bindings: { ...before.bindings, 'palette.open': 'K' } });
  assert.equal(globalBare.code, 'invalid-keymap');

  // `before` already moved palette.open to Mod+J; search.open now collides with it.
  const duplicate = registry.importKeymap({ ...before, bindings: { ...before.bindings, 'search.open': 'Mod+J' } });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, 'conflicting-keymap');
  assert.equal(duplicate.conflicts.length, 1);
  assert.equal(duplicate.conflicts[0].type, 'duplicate');
  assert.deepEqual([duplicate.conflicts[0].commandId, duplicate.conflicts[0].existingCommandId].sort(), ['palette.open', 'search.open']);
  assert.equal(command(registry, 'search.open').binding, 'Mod+Shift+F'); // unchanged
  assert.deepEqual(registry.exportKeymap(), before);

  const overlap = registry.importKeymap({ ...before, bindings: { ...before.bindings, 'editor.save': 'Mod+Shift+F' } });
  assert.equal(overlap.code, 'conflicting-keymap');
  assert.equal(overlap.conflicts[0].type, 'overlap');

  const missingDisabled = registry.importKeymap({ ...before, disabled: 'theme.toggle' });
  assert.equal(missingDisabled.code, 'invalid-keymap');

  // fromKeymap throws on a conflicting document.
  assert.throws(() => ShortcutRegistry.fromKeymap({ ...before, bindings: { ...before.bindings, 'search.open': 'Mod+J' } }),
    (error) => error instanceof ShortcutRegistryError && error.code === 'conflicting-keymap');
});

test('V6.2 shortcuts: import handles unknown ids, missing ids, warnings, cross-platform Mod and reserved warnings', () => {
  const source = fresh('mac');
  const base = source.exportKeymap();

  const withUnknown = { ...base, bindings: { ...base.bindings, 'ghost.command': 'Mod+Q' }, disabled: ['theme.toggle', 'ghost.disabled'] };
  const lenient = fresh('mac');
  const lenientResult = lenient.importKeymap(withUnknown);
  assert.equal(lenientResult.ok, true);
  assert.deepEqual(lenientResult.unknownCommands, ['ghost.command']);
  assert.ok(lenientResult.warnings.some((warning) => warning.includes('ghost.command')));
  assert.ok(lenientResult.warnings.some((warning) => warning.includes('ghost.disabled')));
  assert.equal(command(lenient, 'theme.toggle').enabled, false);

  const strict = fresh('mac');
  const strictResult = strict.importKeymap(withUnknown, { strict: true });
  assert.equal(strictResult.ok, false);
  assert.equal(strictResult.code, 'invalid-keymap');

  // Missing ids fall back to platform defaults (forward compatible with older exports).
  const partialBindings = { ...base.bindings };
  delete partialBindings['palette.open'];
  delete partialBindings['game.pause'];
  const partial = fresh('mac');
  assert.equal(partial.importKeymap({ ...base, bindings: partialBindings }).ok, true);
  assert.equal(command(partial, 'palette.open').binding, 'Mod+K');
  assert.equal(command(partial, 'game.pause').binding, 'Mod+Shift+P');

  // Bindings that equal the default are not stored as overrides.
  const identity = fresh('mac');
  assert.equal(identity.importKeymap(base).changed, false);
  assert.deepEqual(identity.getOverrides(), {});

  // Importing a mac keymap on windows re-resolves Mod to Control + warns.
  const windows = fresh('windows');
  const cross = windows.importKeymap(base);
  assert.equal(cross.ok, true);
  assert.ok(cross.warnings.some((warning) => warning.includes('exported on mac')));
  assert.equal(command(windows, 'palette.open').binding, 'Mod+K');
  assert.equal(command(windows, 'palette.open').resolved, 'Control+K');

  // A reserved combo that was explicitly accepted exports as reserved and imports with a warning,
  // but still succeeds (state remains valid; warning surfaces in detectConflicts).
  const reservedSource = fresh('mac');
  assert.equal(reservedSource.reassign('palette.open', 'Mod+T', { decision: 'replace' }).ok, true);
  const reservedDoc = reservedSource.exportKeymap();
  const reservedTarget = fresh('mac');
  const reservedImport = reservedTarget.importKeymap(reservedDoc);
  assert.equal(reservedImport.ok, true);
  assert.equal(command(reservedTarget, 'palette.open').binding, 'Mod+T');
  const warnings = reservedTarget.detectConflicts();
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].type, 'reserved');
});

// ---------------------------------------------------------------------------
// Cheat sheet
// ---------------------------------------------------------------------------

test('V6.2 shortcuts: live cheat sheet groups commands by category and reflects current state', () => {
  const registry = fresh('mac');
  const sheet = registry.cheatSheet();
  assert.equal(sheet.format, SHORTCUT_CHEATSHEET_FORMAT);
  assert.equal(sheet.version, 1);
  assert.equal(sheet.platform, 'mac');
  assert.equal(sheet.total, SHORTCUT_COMMANDS.length);
  assert.equal(sheet.catalogTotal, SHORTCUT_COMMANDS.length);
  assert.equal(sheet.sections.length, SHORTCUT_CATEGORIES.length);
  assert.deepEqual(sheet.sections.map((section) => section.id), SHORTCUT_CATEGORIES.map((category) => category.id));
  assert.equal(sheet.conflicts.length, 0);
  assert.equal(sheet.blockingConflictCount, 0);

  const palette = sheet.sections[0].commands[0];
  assert.equal(palette.id, 'palette.open');
  assert.equal(palette.title, 'Open command palette');
  assert.equal(palette.scope, 'global');
  assert.equal(palette.scopeLabel, 'Global');
  assert.equal(palette.scopePriority, 0);
  assert.equal(palette.binding, 'Mod+K');
  assert.equal(palette.resolved, 'Meta+K');
  assert.equal(palette.display, '⌘K');
  assert.equal(palette.text, 'Cmd+K');
  assert.equal(palette.enabled, true);
  assert.equal(palette.bound, true);
  assert.equal(palette.customized, false);
  assert.equal(palette.available, null);
  assert.equal(commandIdsIn(sheet).length, SHORTCUT_COMMANDS.length);
  assert.equal(commandIdsIn(sheet)[0], 'palette.open');

  const windowsSheet = fresh('windows').cheatSheet();
  assert.equal(windowsSheet.sections[0].commands[0].display, 'Ctrl+K');
  assert.equal(windowsSheet.sections[0].commands[0].text, 'Ctrl+K');

  // filtering
  const byQuery = registry.cheatSheet({ query: 'command palette' });
  assert.deepEqual(commandIdsIn(byQuery).sort(), ['palette.close', 'palette.open']);
  assert.equal(byQuery.total, 2);
  const multiTerm = registry.cheatSheet({ query: 'game pause' });
  assert.deepEqual(commandIdsIn(multiTerm), ['game.pause']);
  const byDisplay = registry.cheatSheet({ query: 'cmd+k' });
  assert.deepEqual(commandIdsIn(byDisplay), ['palette.open']);
  assert.deepEqual(commandIdsIn(registry.cheatSheet({ query: 'zzzz-no-match' })), []);
  assert.equal(registry.cheatSheet({ query: 'zzzz-no-match' }).sections.length, 0);
  assert.deepEqual(commandIdsIn(registry.cheatSheet({ scope: 'composer' })), ['composer.submit', 'composer.newline', 'chat.stop']);
  assert.deepEqual(commandIdsIn(registry.cheatSheet({ category: 'game' })), ['game.play', 'game.pause', 'game.restart']);

  // live updates: reassign, clear, disable are reflected on the next call
  registry.reassign('palette.open', 'Mod+J');
  registry.clear('chat.new');
  registry.disable('theme.toggle');
  const live = registry.cheatSheet();
  const livePalette = live.sections.flatMap((section) => section.commands).find((entry) => entry.id === 'palette.open');
  assert.equal(livePalette.binding, 'Mod+J');
  assert.equal(livePalette.display, '⌘J');
  assert.equal(livePalette.customized, true);
  const liveChatNew = live.sections.flatMap((section) => section.commands).find((entry) => entry.id === 'chat.new');
  assert.equal(liveChatNew.bound, false);
  assert.equal(liveChatNew.binding, null);
  assert.equal(liveChatNew.display, null);
  const liveTheme = live.sections.flatMap((section) => section.commands).find((entry) => entry.id === 'theme.toggle');
  assert.equal(liveTheme.enabled, false);
  assert.equal(live.disabledCount, 1);
  assert.equal(live.unboundCount, 1);

  const enabledOnly = registry.cheatSheet({ includeDisabled: false });
  assert.equal(enabledOnly.sections.flatMap((section) => section.commands).some((entry) => entry.id === 'theme.toggle'), false);
  assert.equal(enabledOnly.total, SHORTCUT_COMMANDS.length - 1);
});

test('V6.2 shortcuts: cheat sheet availability mirrors resolve guards when activeScopes are given', () => {
  const registry = fresh('mac');
  const sheet = registry.cheatSheet({ activeScopes: ['composer', 'global'], editable: true });
  const byId = new Map(sheet.sections.flatMap((section) => section.commands).map((entry) => [entry.id, entry]));
  assert.equal(byId.get('palette.open').available, true); // allowInInput
  assert.equal(byId.get('composer.submit').available, true);
  assert.equal(byId.get('chat.stop').available, true);
  assert.equal(byId.get('sidebar.toggle').available, false); // allowInInput false
  assert.equal(byId.get('editor.save').available, false); // inactive scope

  const modalSheet = registry.cheatSheet({ activeScopes: ['modal', 'composer', 'global'], editable: true });
  const modalById = new Map(modalSheet.sections.flatMap((section) => section.commands).map((entry) => [entry.id, entry]));
  assert.equal(modalById.get('modal.close').available, true);
  assert.equal(modalById.get('composer.submit').available, false); // allowInModal false
  assert.equal(modalById.get('theme.toggle').available, true); // allowInModal true, allowInInput true
  assert.equal(modalById.get('palette.open').available, false);

  registry.disable('palette.open');
  const afterDisable = registry.cheatSheet({ activeScopes: ['global'] });
  assert.equal(afterDisable.sections.flatMap((section) => section.commands).find((entry) => entry.id === 'palette.open').available, false);
});

// ---------------------------------------------------------------------------
// State snapshots, listing, purity
// ---------------------------------------------------------------------------

test('V6.2 shortcuts: snapshots are isolated, listCommands/listCategories filter correctly, state format is versioned', () => {
  const registry = fresh('mac');
  const state = registry.getState();
  assert.equal(state.format, SHORTCUT_STATE_FORMAT);
  assert.equal(state.version, 1);
  assert.equal(state.platform, 'mac');
  assert.equal(state.deviceId, null);
  assert.deepEqual(state.overrides, {});
  assert.equal(state.commands.length, SHORTCUT_COMMANDS.length);
  assert.equal(state.commands[0].id, 'palette.open');

  // Mutating a snapshot never leaks into the registry.
  state.commands[0].binding = 'HACK';
  state.overrides['palette.open'] = { binding: 'HACK' };
  assert.equal(command(registry, 'palette.open').binding, 'Mod+K');
  assert.deepEqual(registry.getOverrides(), {});

  assert.equal(registry.getCommand('nope'), null);
  assert.equal(registry.listCommands().length, SHORTCUT_COMMANDS.length);
  assert.deepEqual(registry.listCommands({ category: 'help' }).map((entry) => entry.id), ['shortcuts.show']);
  assert.deepEqual(registry.listCommands({ scope: 'editor' }).map((entry) => entry.id), ['editor.save', 'editor.run', 'editor.find']);
  assert.deepEqual(registry.listCommands({ query: 'theme' }).map((entry) => entry.id), ['theme.toggle']);
  registry.disable('theme.toggle');
  registry.clear('chat.new');
  assert.deepEqual(registry.listCommands({ enabled: false }).map((entry) => entry.id), ['theme.toggle']);
  assert.deepEqual(registry.listCommands({ bound: false }).map((entry) => entry.id), ['chat.new']);
  assert.equal(registry.listCommands({ category: 'code', scope: 'editor', enabled: true, bound: true }).length, 3);

  const categories = registry.listCategories();
  assert.equal(categories.length, SHORTCUT_CATEGORIES.length);
  const code = categories.find((category) => category.id === 'code');
  assert.deepEqual({ total: code.total, enabled: code.enabled, bound: code.bound }, { total: 3, enabled: 3, bound: 3 });
  assert.equal(categories.find((category) => category.id === 'workspace').enabled, 1);
  assert.equal(categories.find((category) => category.id === 'chat').bound, 4);

  // The factory and the class constructor are equivalent.
  const factory = createShortcutRegistry({ platform: 'windows', deviceId: 'kbd' });
  assert.ok(factory instanceof ShortcutRegistry);
  assert.equal(factory.platform, 'windows');
  assert.equal(factory.deviceId, 'kbd');

  // Invalid constructor inputs throw with a stable code.
  assert.throws(() => new ShortcutRegistry({ platform: 'plan9' }), (error) => error.code === 'invalid-platform');
  assert.throws(() => new ShortcutRegistry({ platform: 'mac', overrides: { 'ghost.command': { binding: 'Mod+J' } } }),
    (error) => error.code === 'invalid-overrides');
  assert.throws(() => new ShortcutRegistry({ platform: 'mac', overrides: { 'palette.open': { binding: 'Mod' } } }),
    (error) => error.code === 'invalid-overrides');
  assert.throws(() => new ShortcutRegistry({ platform: 'mac', overrides: { 'palette.open': { binding: 'Mod+K', extra: 1 } } }),
    (error) => error.code === 'invalid-overrides');
  assert.throws(() => new ShortcutRegistry({ platform: 'mac', overrides: { 'search.open': { binding: 'Mod+K' } } }),
    (error) => error.code === 'conflicting-overrides' && error.conflicts.length === 1);

  // Valid overrides are accepted and normalized (default-equal values are dropped).
  const withOverrides = new ShortcutRegistry({ platform: 'mac', deviceId: 'external-keyboard', overrides: {
    'palette.open': { binding: 'Mod+J' },
    'chat.new': { binding: null },
    'theme.toggle': { enabled: false },
    'search.open': { binding: 'Mod+Shift+F' }, // same as default → dropped
  } });
  assert.equal(withOverrides.deviceId, 'external-keyboard');
  assert.deepEqual(withOverrides.getOverrides(), {
    'palette.open': { binding: 'Mod+J' },
    'chat.new': { binding: null },
    'theme.toggle': { enabled: false },
  });

  // findConflicts is scope-aware by default and validates its inputs.
  assert.equal(withOverrides.findConflicts('palette.open', 'Mod+J').length, 0); // own binding isn't a conflict
  assert.equal(withOverrides.findConflicts('editor.run', 'Mod+Enter').length, 0);
  assert.equal(withOverrides.findConflicts('search.open', 'Mod+J')[0].existingCommandId, 'palette.open');
  const contextual = withOverrides.findConflicts('editor.save', 'Mod+Shift+F');
  assert.deepEqual(contextual.map((entry) => `${entry.type}:${entry.existingCommandId}`), ['overlap:editor.find']);
  const strictAny = withOverrides.findConflicts('editor.save', 'Mod+Shift+F', { anyScope: true });
  assert.ok(strictAny.some((entry) => entry.type === 'duplicate' && entry.existingCommandId === 'search.open'));
  assert.ok(strictAny.some((entry) => entry.type === 'overlap' && entry.existingCommandId === 'editor.find'));
  assert.throws(() => withOverrides.findConflicts('nope', 'Mod+J'), (error) => error.code === 'unknown-command');
  assert.throws(() => withOverrides.findConflicts('palette.open', 'nope'), (error) => error.code === 'invalid-combo');
});

// ---------------------------------------------------------------------------
// Persistence: platform/device override model + serialization helpers
// ---------------------------------------------------------------------------

test('V6.2 shortcuts: preferences model keeps overrides isolated per platform and device', () => {
  const empty = createShortcutPreferences();
  assert.deepEqual(empty, { format: SHORTCUT_PREFERENCES_FORMAT, version: SHORTCUT_PREFERENCES_VERSION, devices: [] });
  assert.deepEqual(validateShortcutPreferences(empty), { ok: true, errors: [] });

  let prefs = setDeviceOverrides(empty, { platform: 'mac', overrides: { 'palette.open': { binding: 'Mod+J' } } });
  prefs = setDeviceOverrides(prefs, { platform: 'windows', deviceId: 'desktop', overrides: { 'chat.new': { binding: 'Mod+Alt+J' } } });
  prefs = setDeviceOverrides(prefs, { platform: 'mac', deviceId: 'external-keyboard', overrides: { 'sidebar.toggle': { enabled: false } } });
  assert.equal(prefs.devices.length, 3);
  assert.deepEqual(prefs.devices.map((entry) => `${entry.platform}/${entry.deviceId}`), ['mac/default', 'mac/external-keyboard', 'windows/desktop']);
  assert.deepEqual(getDeviceOverrides(prefs, { platform: 'mac' }), {
    platform: 'mac', deviceId: DEFAULT_DEVICE_ID, overrides: { 'palette.open': { binding: 'Mod+J' } },
  });
  assert.equal(getDeviceOverrides(prefs, { platform: 'linux' }), null);
  assert.equal(listDeviceOverrides(prefs).length, 3);
  assert.equal(validateShortcutPreferences(prefs).ok, true);
  // setDeviceOverrides never mutates its input.
  assert.equal(empty.devices.length, 0);

  // Registry ↔ preferences integration for a specific platform/device.
  const macDefault = registryForDevice(prefs, { platform: 'mac' });
  assert.equal(command(macDefault, 'palette.open').binding, 'Mod+J');
  assert.equal(command(macDefault, 'chat.new').binding, 'Mod+Alt+N'); // default
  const macKeyboard = registryForDevice(prefs, { platform: 'mac', deviceId: 'external-keyboard' });
  assert.equal(command(macKeyboard, 'sidebar.toggle').enabled, false);
  assert.equal(command(macKeyboard, 'palette.open').binding, 'Mod+K'); // unaffected by other device
  const windowsDesktop = registryForDevice(prefs, { platform: 'windows', deviceId: 'desktop' });
  assert.equal(command(windowsDesktop, 'chat.new').binding, 'Mod+Alt+J');
  assert.equal(command(windowsDesktop, 'chat.new').resolved, 'Control+Alt+J');
  const unknownDevice = registryForDevice(prefs, { platform: 'mac', deviceId: 'brand-new' });
  assert.equal(unknownDevice.deviceId, 'brand-new');
  assert.deepEqual(unknownDevice.getOverrides(), {});

  // Saving a mutated registry back only touches its own platform/device entry.
  const edited = registryForDevice(prefs, { platform: 'mac', deviceId: 'external-keyboard' });
  edited.reassign('palette.open', 'Mod+Shift+K');
  edited.restoreCommand('sidebar.toggle');
  const saved = saveRegistryForDevice(prefs, edited, { deviceId: 'external-keyboard' });
  assert.deepEqual(getDeviceOverrides(saved, { platform: 'mac', deviceId: 'external-keyboard' }).overrides, { 'palette.open': { binding: 'Mod+Shift+K' } });
  assert.deepEqual(getDeviceOverrides(saved, { platform: 'mac' }).overrides, { 'palette.open': { binding: 'Mod+J' } });
  assert.deepEqual(getDeviceOverrides(prefs, { platform: 'mac', deviceId: 'external-keyboard' }).overrides, { 'sidebar.toggle': { enabled: false } });

  // Device id falls back to the registry's deviceId, or 'default' when null.
  const named = fresh('mac', { deviceId: 'studio-keyboard' });
  named.reassign('palette.open', 'Mod+H');
  const savedNamed = saveRegistryForDevice(prefs, named);
  assert.equal(getDeviceOverrides(savedNamed, { platform: 'mac', deviceId: 'studio-keyboard' }).overrides['palette.open'].binding, 'Mod+H');
  assert.equal(getDeviceOverrides(saveRegistryForDevice(empty, fresh('mac')), { platform: 'mac' }), null); // no overrides → no entry

  // Empty overrides remove the entry; removeDeviceOverrides drops a device explicitly.
  const removed = setDeviceOverrides(prefs, { platform: 'windows', deviceId: 'desktop', overrides: {} });
  assert.equal(getDeviceOverrides(removed, { platform: 'windows', deviceId: 'desktop' }), null);
  const explicitlyRemoved = removeDeviceOverrides(prefs, { platform: 'mac' });
  assert.equal(explicitlyRemoved.devices.length, 2);
  assert.equal(getDeviceOverrides(explicitlyRemoved, { platform: 'mac' }), null);

  // Validation failures throw stable codes.
  assert.throws(() => setDeviceOverrides(prefs, { platform: 'plan9', overrides: {} }), (error) => error.code === 'invalid-platform');
  assert.throws(() => setDeviceOverrides(prefs, { platform: 'mac', overrides: { ghost: { binding: 'Mod+J' } } }), (error) => error.code === 'invalid-overrides');
  assert.throws(() => setDeviceOverrides(prefs, { platform: 'mac', overrides: { 'palette.open': { binding: 'Mod+J' }, 'search.open': { binding: 'Mod+J' } } }),
    (error) => error.code === 'invalid-preferences');
  assert.throws(() => registryForDevice({ format: 'x' }, { platform: 'mac' }), (error) => error.code === 'invalid-preferences');
  assert.deepEqual(validateShortcutPreferences({ format: 'x' }).ok, false);
  assert.equal(validateShortcutPreferences({ ...prefs, version: 99 }).ok, false);
});

test('V6.2 shortcuts: preferences serialize/deserialize deterministically and reject corrupt payloads', () => {
  let prefs = createShortcutPreferences();
  prefs = setDeviceOverrides(prefs, { platform: 'mac', overrides: { 'palette.open': { binding: 'Mod+J' }, 'chat.new': { binding: null } } });
  prefs = setDeviceOverrides(prefs, { platform: 'linux', deviceId: 'ci', overrides: { 'theme.toggle': { enabled: false } } });
  const json = serializePreferences(prefs);
  assert.equal(typeof json, 'string');
  assert.deepEqual(JSON.parse(json), prefs);
  const roundtripped = deserializePreferences(json);
  assert.deepEqual(roundtripped, prefs);
  assert.equal(serializePreferences(roundtripped), json);
  assert.deepEqual(registryForDevice(roundtripped, { platform: 'mac' }).getOverrides(), prefs.devices[0].overrides);

  assert.throws(() => deserializePreferences('{not json'), (error) => error.code === 'invalid-preferences');
  assert.throws(() => deserializePreferences(42), (error) => error.code === 'invalid-preferences');
  assert.throws(() => deserializePreferences(JSON.stringify({ format: SHORTCUT_PREFERENCES_FORMAT, version: 1 })), (error) => error.code === 'invalid-preferences');
  assert.throws(() => serializePreferences({}), (error) => error.code === 'invalid-preferences');
});

test('V6.2 shortcuts: storage adapter uses only the injected localStorage-like object', () => {
  const map = new Map();
  const storage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
  };
  assert.throws(() => createShortcutPreferencesStore({ storage: null }), (error) => error.code === 'invalid-storage');

  const store = createShortcutPreferencesStore({ storage });
  assert.equal(store.key, SHORTCUT_PREFERENCES_KEY);
  assert.deepEqual(store.load(), createShortcutPreferences()); // empty storage
  const registry = store.loadRegistry({ platform: 'mac', deviceId: 'default' });
  assert.equal(command(registry, 'palette.open').binding, 'Mod+K');
  registry.reassign('palette.open', 'Mod+J');
  registry.disable('theme.toggle');
  const savedPrefs = store.saveRegistry(registry);
  assert.equal(savedPrefs.devices.length, 1);
  assert.ok(map.has(SHORTCUT_PREFERENCES_KEY));
  assert.equal(JSON.parse(map.get(SHORTCUT_PREFERENCES_KEY)).format, SHORTCUT_PREFERENCES_FORMAT);

  const reloaded = store.loadRegistry({ platform: 'mac', deviceId: 'default' });
  assert.equal(command(reloaded, 'palette.open').binding, 'Mod+J');
  assert.equal(command(reloaded, 'theme.toggle').enabled, false);
  // A second device starts from defaults and does not overwrite the first.
  const second = store.loadRegistry({ platform: 'mac', deviceId: 'second' });
  assert.equal(command(second, 'palette.open').binding, 'Mod+K');
  second.reassign('palette.open', 'Mod+Shift+J');
  store.saveRegistry(second, { deviceId: 'second' });
  assert.equal(store.load().devices.length, 2);

  // Corrupt stored JSON surfaces as invalid-preferences instead of being silently swallowed.
  map.set(SHORTCUT_PREFERENCES_KEY, '{"format":"broken"}');
  assert.throws(() => store.load(), (error) => error.code === 'invalid-preferences');
});
