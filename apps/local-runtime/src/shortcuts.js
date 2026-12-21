/**
 * V6.2 — isolated keyboard shortcut command registry.
 *
 * Pure, dependency-free ESM. No DOM/browser-server imports: callers pass plain
 * event-shaped objects and plain storage-like objects. Everything in this module
 * can run in Node tests, the browser bundle or the local runtime unchanged.
 *
 * Model
 * -----
 * - Commands have stable ids (`SHORTCUT_COMMANDS`). Titles/descriptions/defaults
 *   may evolve; ids must not be renamed.
 * - Bindings are stored in *portable* form: `Mod` means Meta on macOS and
 *   Control everywhere else. `resolveCombo(combo, platform)` expands them.
 * - A registry is one platform + one device id + a sparse `overrides` map
 *   `{ [commandId]: { binding?: string|null, enabled?: false } }`.
 * - Scopes have a numeric priority. `resolve()` matches a combo against every
 *   active scope and returns the highest-priority eligible command. Scopes that
 *   differ never conflict by default: this is how `Mod+Enter` can mean
 *   "send" in the composer, "run" in the editor and "play" in the game, and how
 *   Escape closes the dialog before it stops the composer.
 * - Conflict detection is scope-aware: duplicate (same resolved combo, same
 *   scope), overlap (same key in the same scope, differing only by Shift) and
 *   reserved (a combo owned by the browser/OS on this platform). Reserved
 *   conflicts are warnings that require an explicit `replace` decision; after
 *   that they remain reported as warnings but never block a state.
 * - Every mutation returns `{ ok, changed, state }` on success or
 *   `{ ok:false, code, ... }` and leaves the registry untouched. Conflicts need
 *   an explicit `{ decision: 'replace' | 'swap' | 'cancel' }`.
 * - `exportKeymap()` / `importKeymap()` use a versioned portable document;
 *   preferences are kept per platform + device through plain serialization
 *   helpers, never by touching global storage.
 */

export const SHORTCUT_KEYMAP_FORMAT = 'shall-shortcut-keymap';
export const SHORTCUT_KEYMAP_VERSION = 1;
export const SHORTCUT_PREFERENCES_FORMAT = 'shall-shortcut-preferences';
export const SHORTCUT_PREFERENCES_VERSION = 1;
export const SHORTCUT_STATE_FORMAT = 'shall-shortcuts-state';
export const SHORTCUT_CHEATSHEET_FORMAT = 'shall-shortcuts-cheatsheet';
export const SHORTCUT_PREFERENCES_KEY = 'shall.shortcuts.preferences.v1';
export const DEFAULT_DEVICE_ID = 'default';
export const PLATFORMS = Object.freeze(['mac', 'windows', 'linux', 'other']);

/** Error thrown for programmer errors (unknown command id, malformed combo, invalid document). */
export class ShortcutRegistryError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ShortcutRegistryError';
    this.code = code;
    Object.assign(this, details);
  }
}

const fail = (code, extra = {}) => ({ ok: false, code, ...extra });
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// ---------------------------------------------------------------------------
// Platforms
// ---------------------------------------------------------------------------

/**
 * Map a free-form platform hint (Node's `process.platform`, `navigator.platform`,
 * a user agent string, ...) to one of PLATFORMS. Unknown hints become `other`.
 */
export function platformFromUserAgent(input = '') {
  const value = String(input ?? '').toLowerCase();
  if (!value) return 'other';
  if (value.includes('mac') || value.includes('darwin') || value.includes('iphone') || value.includes('ipad') || value.includes('ipod') || value.includes('ios')) return 'mac';
  if (value.includes('win')) return 'windows';
  if (value.includes('linux') || value.includes('x11') || value.includes('cros') || value.includes('android')) return 'linux';
  return 'other';
}

/** Map aliases (`darwin`, `win32`, `macos`, ...) to a canonical platform, or null. */
export function normalizePlatform(value) {
  if (value === null || value === undefined || value === '') return 'other';
  const raw = String(value).trim().toLowerCase();
  if (!raw) return 'other';
  if (raw === 'mac' || raw === 'macos' || raw === 'darwin' || raw === 'osx' || raw === 'iphone' || raw === 'ipad') return 'mac';
  if (raw === 'windows' || raw === 'win' || raw === 'win32') return 'windows';
  if (raw === 'linux' || raw === 'x11' || raw === 'cros' || raw === 'chromeos' || raw === 'android') return 'linux';
  if (raw === 'other') return 'other';
  return null;
}

/** Detect the host platform without requiring DOM globals (Node, browser, worker all work). */
export function detectPlatform() {
  const proc = globalThis.process;
  if (proc && typeof proc.platform === 'string') {
    if (proc.platform === 'darwin') return 'mac';
    if (proc.platform === 'win32') return 'windows';
    if (proc.platform === 'linux') return 'linux';
    if (proc.platform === 'android') return 'linux';
  }
  const nav = globalThis.navigator;
  const hint = nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || '';
  return platformFromUserAgent(hint);
}

// ---------------------------------------------------------------------------
// Combo parsing / validation / formatting
// ---------------------------------------------------------------------------

const PORTABLE_MODIFIER_ORDER = ['Mod', 'Control', 'Alt', 'Shift', 'Meta'];
const MODIFIER_ALIASES = new Map([
  ['mod', 'Mod'],
  ['cmd', 'Meta'], ['command', 'Meta'], ['meta', 'Meta'], ['super', 'Meta'], ['win', 'Meta'], ['windows', 'Meta'],
  ['ctrl', 'Control'], ['control', 'Control'],
  ['alt', 'Alt'], ['option', 'Alt'], ['opt', 'Alt'],
  ['shift', 'Shift'],
]);
const MODIFIER_EVENT_KEYS = new Set(['shift', 'control', 'alt', 'meta', 'os', 'altgraph', 'capslock', 'fn', 'dead']);
const NAMED_KEYS = new Map([
  ['enter', 'Enter'], ['return', 'Enter'],
  ['escape', 'Escape'], ['esc', 'Escape'],
  ['tab', 'Tab'], ['space', 'Space'], ['spacebar', 'Space'],
  ['backspace', 'Backspace'], ['delete', 'Delete'], ['del', 'Delete'],
  ['insert', 'Insert'], ['ins', 'Insert'], ['home', 'Home'], ['end', 'End'],
  ['pageup', 'PageUp'], ['pgup', 'PageUp'], ['pagedown', 'PageDown'], ['pgdn', 'PageDown'],
  ['arrowup', 'ArrowUp'], ['up', 'ArrowUp'],
  ['arrowdown', 'ArrowDown'], ['down', 'ArrowDown'],
  ['arrowleft', 'ArrowLeft'], ['left', 'ArrowLeft'],
  ['arrowright', 'ArrowRight'], ['right', 'ArrowRight'],
]);
const PUNCTUATION_KEYS = new Set([',', '.', '/', '\\', ';', "'", '[', ']', '-', '=', '`']);
const PUNCTUATION_ALIASES = new Map([
  ['comma', ','], ['period', '.'], ['slash', '/'], ['backslash', '\\'], ['semicolon', ';'], ['quote', "'"],
  ['bracketleft', '['], ['bracketright', ']'], ['minus', '-'], ['equal', '='], ['backquote', '`'],
]);
const PLUS_KEY = 'Plus';
const SHIFTED_SYMBOL_TO_KEY = new Map([
  ['!', '1'], ['@', '2'], ['#', '3'], ['$', '4'], ['%', '5'], ['^', '6'], ['&', '7'], ['*', '8'], ['(', '9'], [')', '0'],
  ['_', '-'], ['+', PLUS_KEY], ['{', '['], ['}', ']'], ['|', '\\'], [':', ';'], ['"', "'"], ['<', ','], ['>', '.'], ['?', '/'], ['~', '`'],
]);
const KEY_FROM_CODE = new Map([
  ['Space', 'Space'], ['Enter', 'Enter'], ['NumpadEnter', 'Enter'], ['Escape', 'Escape'], ['Tab', 'Tab'],
  ['Backspace', 'Backspace'], ['Delete', 'Delete'], ['Insert', 'Insert'], ['Home', 'Home'], ['End', 'End'],
  ['PageUp', 'PageUp'], ['PageDown', 'PageDown'], ['ArrowUp', 'ArrowUp'], ['ArrowDown', 'ArrowDown'],
  ['ArrowLeft', 'ArrowLeft'], ['ArrowRight', 'ArrowRight'], ['Comma', ','], ['Period', '.'],
  ['Slash', '/'], ['Backslash', '\\'], ['Semicolon', ';'], ['Quote', "'"], ['BracketLeft', '['],
  ['BracketRight', ']'], ['Minus', '-'], ['Equal', '='], ['Backquote', '`'], ['NumpadAdd', PLUS_KEY],
  ['NumpadSubtract', '-'], ['NumpadDivide', '/'], ['NumpadDecimal', '.'],
]);

const MAC_MOD_SYMBOLS = { Control: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' };
const MAC_KEY_SYMBOLS = {
  Enter: '↩', Escape: '⎋', Tab: '⇥', Space: '␣', Backspace: '⌫', Delete: '⌦',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Plus: '+',
};
const TEXT_MODIFIER_NAMES = {
  mac: { Meta: 'Cmd', Control: 'Control', Alt: 'Option', Shift: 'Shift' },
  windows: { Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Meta: 'Win' },
  linux: { Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Meta: 'Super' },
  other: { Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Meta: 'Meta' },
};

/** Canonicalise one key token. Returns `{ key }` or `{ error }`. */
function canonicalKeyToken(rawToken) {
  const token = String(rawToken).trim();
  if (!token) return { error: 'Empty key token.' };
  const lower = token.toLowerCase();
  if (MODIFIER_ALIASES.has(lower)) return { error: `"${token}" is a modifier, not a key.` };
  if (NAMED_KEYS.has(lower)) return { key: NAMED_KEYS.get(lower) };
  if (PUNCTUATION_ALIASES.has(lower)) return { key: PUNCTUATION_ALIASES.get(lower) };
  if (lower === 'plus') return { key: PLUS_KEY };
  if (SHIFTED_SYMBOL_TO_KEY.has(token)) return { error: `"${token}" is a shifted key; use the unshifted key with Shift instead.` };
  if (/^[a-z]$/i.test(token)) return { key: token.toUpperCase() };
  if (/^[0-9]$/.test(token)) return { key: token };
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(token)) return { key: token.toUpperCase() };
  if (PUNCTUATION_KEYS.has(token)) return { key: token };
  return { error: `Unknown key "${token}".` };
}

function isPrintableKey(key) {
  if (key === 'Space' || key === PLUS_KEY) return true;
  if (PUNCTUATION_KEYS.has(key)) return true;
  return /^[A-Z0-9]$/.test(key);
}

/** Parse a combo into its portable and platform-resolved forms. */
function parseComboInternal(raw, platform) {
  if (typeof raw !== 'string') return { ok: false, errors: ['Shortcut combination must be a string.'] };
  const text = raw.trim();
  if (!text) return { ok: false, errors: ['Shortcut combination is empty.'] };
  if (text.length > 100) return { ok: false, errors: ['Shortcut combination is too long (max 100 characters).'] };
  const tokens = text.split('+').map((token) => token.trim());
  if (tokens.some((token) => token.length === 0)) {
    return { ok: false, errors: [`Malformed shortcut "${raw}": empty token. Use "Plus" for the + key.`] };
  }
  const modifiers = new Set();
  const keys = [];
  const errors = [];
  for (const token of tokens) {
    const modifier = MODIFIER_ALIASES.get(token.toLowerCase());
    if (modifier) {
      if (modifiers.has(modifier)) { errors.push(`Shortcut "${raw}" repeats the ${modifier} modifier.`); continue; }
      modifiers.add(modifier);
      continue;
    }
    const parsedKey = canonicalKeyToken(token);
    if (parsedKey.error) errors.push(parsedKey.error);
    else keys.push(parsedKey.key);
  }
  if (errors.length) return { ok: false, errors };
  if (keys.length === 0) return { ok: false, errors: ['Shortcut needs one non-modifier key.'] };
  if (keys.length > 1) return { ok: false, errors: [`Shortcut "${raw}" has more than one non-modifier key.`] };

  const modKey = platform === 'mac' ? 'Meta' : 'Control';
  const resolvedSet = new Set();
  for (const modifier of modifiers) {
    const resolvedModifier = modifier === 'Mod' ? modKey : modifier;
    if (resolvedSet.has(resolvedModifier)) {
      return { ok: false, errors: [`Shortcut "${raw}" repeats the ${resolvedModifier} modifier.`] };
    }
    resolvedSet.add(resolvedModifier);
  }
  const portableSet = new Set();
  for (const modifier of resolvedSet) portableSet.add(modifier === modKey ? 'Mod' : modifier);
  const portableModifiers = PORTABLE_MODIFIER_ORDER.filter((modifier) => portableSet.has(modifier));
  // Keep the platform mod key first (it was "Mod" in the portable order), then
  // Control, Alt, Shift and Meta in their stable order.
  const resolvedModifiers = [];
  if (resolvedSet.has(modKey)) resolvedModifiers.push(modKey);
  for (const modifier of ['Control', 'Alt', 'Shift', 'Meta']) {
    if (modifier !== modKey && resolvedSet.has(modifier)) resolvedModifiers.push(modifier);
  }
  const key = keys[0];
  return {
    ok: true,
    errors: [],
    platform,
    key,
    modifiers: portableModifiers,
    resolvedModifiers,
    combo: [...portableModifiers, key].join('+'),
    resolved: [...resolvedModifiers, key].join('+'),
  };
}

/**
 * Validate/normalize a combo.
 * @returns {{ok:boolean, errors:string[], combo?:string, resolved?:string, key?:string, modifiers?:string[], resolvedModifiers?:string[], platform?:string}}
 */
export function validateCombo(combo, { platform = 'other', scope = null } = {}) {
  const normalizedPlatform = normalizePlatform(platform);
  if (!normalizedPlatform) {
    return { ok: false, errors: [`Unknown platform "${platform}".`], combo: null, resolved: null };
  }
  const parsed = parseComboInternal(combo, normalizedPlatform);
  if (!parsed.ok) return { ok: false, errors: parsed.errors, combo: null, resolved: null, platform: normalizedPlatform };
  const errors = [];
  if (scope !== null && scope !== undefined) {
    const scopeInfo = SHORTCUT_SCOPES[scope];
    if (!scopeInfo) errors.push(`Unknown shortcut scope "${scope}".`);
    else {
      const hasFunctionalModifier = parsed.resolvedModifiers.some((modifier) => modifier === 'Meta' || modifier === 'Control' || modifier === 'Alt');
      if (!hasFunctionalModifier) {
        if (scope === 'global') errors.push('Global shortcuts need at least one of Mod, Control, Alt or Meta.');
        else if (isPrintableKey(parsed.key)) errors.push(`"${parsed.key}" is a printable key; add Mod, Control or Alt, or use a non-printing key such as Enter or Escape.`);
      }
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    combo: parsed.combo,
    resolved: parsed.resolved,
    key: parsed.key,
    modifiers: parsed.modifiers,
    resolvedModifiers: parsed.resolvedModifiers,
    platform: normalizedPlatform,
  };
}

/** Normalize to the portable canonical form; throws ShortcutRegistryError('invalid-combo') when malformed. */
export function normalizeCombo(combo, { platform = 'other' } = {}) {
  const normalizedPlatform = normalizePlatform(platform);
  if (!normalizedPlatform) throw new ShortcutRegistryError('invalid-platform', `Unknown platform "${platform}".`);
  const parsed = parseComboInternal(combo, normalizedPlatform);
  if (!parsed.ok) throw new ShortcutRegistryError('invalid-combo', parsed.errors.join(' '), { errors: parsed.errors });
  return parsed.combo;
}

/** Expand `Mod` for a platform: `Mod+K` → `Meta+K` (mac) / `Control+K` (elsewhere). */
export function resolveCombo(combo, platform = 'other') {
  const normalizedPlatform = normalizePlatform(platform);
  if (!normalizedPlatform) throw new ShortcutRegistryError('invalid-platform', `Unknown platform "${platform}".`);
  const parsed = parseComboInternal(combo, normalizedPlatform);
  if (!parsed.ok) throw new ShortcutRegistryError('invalid-combo', parsed.errors.join(' '), { errors: parsed.errors });
  return parsed.resolved;
}

/** Human-readable combo. `style`: 'text' | 'symbols' (mac only) | 'display' (symbols on mac, text elsewhere). */
export function formatCombo(combo, { platform = 'other', style = 'text' } = {}) {
  const normalizedPlatform = normalizePlatform(platform);
  if (!normalizedPlatform) throw new ShortcutRegistryError('invalid-platform', `Unknown platform "${platform}".`);
  const parsed = parseComboInternal(combo, normalizedPlatform);
  if (!parsed.ok) throw new ShortcutRegistryError('invalid-combo', parsed.errors.join(' '), { errors: parsed.errors });
  const resolvedStyle = style === 'display' ? (normalizedPlatform === 'mac' ? 'symbols' : 'text') : style;
  if (resolvedStyle === 'symbols' && normalizedPlatform === 'mac') {
    const modifierSymbols = ['Control', 'Alt', 'Shift', 'Meta']
      .filter((modifier) => parsed.resolvedModifiers.includes(modifier))
      .map((modifier) => MAC_MOD_SYMBOLS[modifier])
      .join('');
    const keySymbol = parsed.key === PLUS_KEY ? '+' : (MAC_KEY_SYMBOLS[parsed.key] ?? parsed.key);
    return `${modifierSymbols}${keySymbol}`;
  }
  const names = TEXT_MODIFIER_NAMES[normalizedPlatform];
  const parts = parsed.resolvedModifiers.map((modifier) => names[modifier]);
  parts.push(parsed.key === PLUS_KEY ? '+' : parsed.key);
  return parts.join('+');
}

function keyFromEventKey(keyRaw) {
  if (keyRaw === ' ') return 'Space';
  const lower = keyRaw.toLowerCase();
  if (NAMED_KEYS.has(lower)) return NAMED_KEYS.get(lower);
  if (SHIFTED_SYMBOL_TO_KEY.has(keyRaw)) return SHIFTED_SYMBOL_TO_KEY.get(keyRaw);
  if (keyRaw === '+') return PLUS_KEY;
  if (/^[a-z]$/i.test(keyRaw)) return keyRaw.toUpperCase();
  if (/^[0-9]$/.test(keyRaw)) return keyRaw;
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(keyRaw)) return keyRaw.toUpperCase();
  if (PUNCTUATION_KEYS.has(keyRaw)) return keyRaw;
  if (PUNCTUATION_ALIASES.has(lower)) return PUNCTUATION_ALIASES.get(lower);
  return null;
}

function keyFromCode(code) {
  if (typeof code !== 'string') return null;
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return KEY_FROM_CODE.get(code) ?? null;
}

/**
 * Convert a DOM-like keyboard event into a portable combo string, or null.
 * Accepts a plain object: `{ key, code?, ctrlKey?, metaKey?, altKey?, shiftKey?, isComposing? }`.
 * Using the base key for shifted symbols keeps `Mod+Shift+/` representable.
 */
export function eventToCombo(event, { platform = 'other' } = {}) {
  if (!event || typeof event !== 'object') return null;
  if (event.isComposing) return null;
  const normalizedPlatform = normalizePlatform(platform) ?? 'other';
  const keyRaw = typeof event.key === 'string' ? event.key : '';
  if (!keyRaw || keyRaw === 'Dead' || keyRaw === 'Process' || keyRaw === 'Unidentified') return null;
  if (MODIFIER_EVENT_KEYS.has(keyRaw.toLowerCase())) return null;
  let key = keyFromEventKey(keyRaw);
  if (!key && typeof event.code === 'string') key = keyFromCode(event.code);
  if (!key) return null;

  const modifiers = new Set();
  if (event.ctrlKey) modifiers.add('Control');
  if (event.altKey) modifiers.add('Alt');
  if (event.shiftKey) modifiers.add('Shift');
  if (event.metaKey) modifiers.add('Meta');

  const modKey = normalizedPlatform === 'mac' ? 'Meta' : 'Control';
  const portable = [];
  if (modifiers.has(modKey)) portable.push('Mod');
  for (const modifier of ['Control', 'Alt', 'Shift', 'Meta']) {
    if (modifier !== modKey && modifiers.has(modifier)) portable.push(modifier);
  }
  return [...portable, key].join('+');
}

// ---------------------------------------------------------------------------
// Scopes
// ---------------------------------------------------------------------------

/**
 * Focus scopes and their dispatch priority (higher wins). Callers pass the
 * currently active scopes to `registry.resolve()` — e.g. `['composer', 'global']`
 * while typing in the composer, or `['modal', 'composer', 'global']` for a
 * dialog opened over it.
 */
export const SHORTCUT_SCOPES = Object.freeze({
  global: Object.freeze({ id: 'global', label: 'Global', priority: 0 }),
  game: Object.freeze({ id: 'game', label: 'Game Studio', priority: 10 }),
  editor: Object.freeze({ id: 'editor', label: 'Code editor', priority: 20 }),
  composer: Object.freeze({ id: 'composer', label: 'Composer', priority: 30 }),
  modal: Object.freeze({ id: 'modal', label: 'Dialog', priority: 40 }),
  palette: Object.freeze({ id: 'palette', label: 'Command palette', priority: 50 }),
});

/**
 * Build the active scope list for the current keyboard focus. `focus` is one of
 * 'page' | 'composer' | 'editor' | 'game'. An open overlay (palette, then
 * dialog) owns the keyboard layer: its scope replaces the page focus scope and
 * `global` is always included. Callers that want several scopes to be eligible
 * at once (priority decides) can still pass their own array to resolve().
 */
export function buildActiveScopes({ focus = 'page', modalOpen = false, paletteOpen = false } = {}) {
  if (paletteOpen) return ['palette', 'global'];
  if (modalOpen) return ['modal', 'global'];
  if (focus === 'composer' || focus === 'editor' || focus === 'game') return [focus, 'global'];
  return ['global'];
}

// ---------------------------------------------------------------------------
// Commands (stable ids — never rename; titles/defaults may evolve)
// ---------------------------------------------------------------------------

export const SHORTCUT_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'navigation', label: 'Navigation & palette', order: 10 }),
  Object.freeze({ id: 'workspace', label: 'Layout & appearance', order: 20 }),
  Object.freeze({ id: 'chat', label: 'Chat & composer', order: 30 }),
  Object.freeze({ id: 'code', label: 'Code editor', order: 40 }),
  Object.freeze({ id: 'game', label: 'Game Studio', order: 50 }),
  Object.freeze({ id: 'help', label: 'Help', order: 60 }),
]);

const RAW_COMMANDS = [
  {
    id: 'palette.open', title: 'Open command palette', category: 'navigation', scope: 'global', defaultBinding: 'Mod+K',
    allowInInput: true, allowInModal: false, repeatable: false,
    description: 'Open the searchable command palette.',
    keywords: ['command', 'palette', 'actions', 'run', 'search'],
  },
  {
    id: 'search.open', title: 'Search workspace', category: 'navigation', scope: 'global', defaultBinding: 'Mod+Shift+F',
    allowInInput: true, allowInModal: false, repeatable: false,
    description: 'Search the current workspace.',
    keywords: ['search', 'find', 'workspace', 'global'],
  },
  {
    id: 'view.chat', title: 'Switch to Chat', category: 'navigation', scope: 'global', defaultBinding: 'Mod+Alt+1',
    allowInInput: true, allowInModal: false, repeatable: false,
    description: 'Show the Chat primary tab.',
    keywords: ['chat', 'tab', 'view', 'navigate'],
  },
  {
    id: 'view.code', title: 'Switch to Code', category: 'navigation', scope: 'global', defaultBinding: 'Mod+Alt+2',
    allowInInput: true, allowInModal: false, repeatable: false,
    description: 'Show the Code primary tab.',
    keywords: ['code', 'tab', 'view', 'navigate'],
  },
  {
    id: 'view.gameStudio', title: 'Switch to Game Studio', category: 'navigation', scope: 'global', defaultBinding: 'Mod+Alt+3',
    allowInInput: true, allowInModal: false, repeatable: false,
    description: 'Show the Game Studio primary tab.',
    keywords: ['game', 'studio', 'tab', 'view', 'navigate'],
  },
  {
    id: 'modal.close', title: 'Close dialog', category: 'navigation', scope: 'modal', defaultBinding: 'Escape',
    allowInInput: true, allowInModal: true, repeatable: false,
    description: 'Close the dialog that currently has focus.',
    keywords: ['close', 'cancel', 'dialog', 'modal', 'escape'],
  },
  {
    id: 'palette.close', title: 'Close command palette', category: 'navigation', scope: 'palette', defaultBinding: 'Escape',
    allowInInput: true, allowInModal: false, repeatable: false,
    description: 'Dismiss the command palette and return focus to the page.',
    keywords: ['close', 'dismiss', 'palette', 'escape'],
  },
  {
    id: 'sidebar.toggle', title: 'Toggle sidebar', category: 'workspace', scope: 'global', defaultBinding: 'Mod+B',
    allowInInput: false, allowInModal: false, repeatable: false,
    description: 'Collapse or expand the sidebar.',
    keywords: ['sidebar', 'collapse', 'layout', 'panel'],
  },
  {
    id: 'theme.toggle', title: 'Toggle light / dark theme', category: 'workspace', scope: 'global', defaultBinding: 'Mod+Alt+T',
    allowInInput: true, allowInModal: true, repeatable: false,
    description: 'Switch between the light and dark appearance.',
    keywords: ['theme', 'dark', 'light', 'appearance'],
  },
  {
    id: 'chat.new', title: 'New chat', category: 'chat', scope: 'global', defaultBinding: 'Mod+Alt+N',
    allowInInput: true, allowInModal: false, repeatable: false,
    description: 'Start a new conversation.',
    keywords: ['new', 'chat', 'conversation', 'compose'],
  },
  {
    id: 'composer.focus', title: 'Focus composer', category: 'chat', scope: 'global', defaultBinding: 'Mod+Alt+C',
    allowInInput: true, allowInModal: false, repeatable: false,
    description: 'Move keyboard focus to the composer.',
    keywords: ['composer', 'focus', 'input', 'prompt', 'message'],
  },
  {
    id: 'composer.submit', title: 'Send prompt', category: 'chat', scope: 'composer', defaultBinding: 'Mod+Enter',
    allowInInput: true, allowInModal: false, repeatable: false,
    description: 'Send the prompt in the composer.',
    keywords: ['send', 'submit', 'prompt', 'composer'],
  },
  {
    id: 'composer.newline', title: 'Insert a new line in the composer', category: 'chat', scope: 'composer', defaultBinding: 'Shift+Enter',
    allowInInput: true, allowInModal: false, repeatable: true,
    description: 'Add a line break without sending the prompt.',
    keywords: ['newline', 'line', 'composer', 'shift', 'enter'],
  },
  {
    id: 'chat.stop', title: 'Stop the active response', category: 'chat', scope: 'composer', defaultBinding: 'Escape',
    allowInInput: true, allowInModal: false, repeatable: false,
    description: 'Stop the response that is currently streaming in the composer.',
    keywords: ['stop', 'cancel', 'interrupt', 'response'],
  },
  {
    id: 'editor.save', title: 'Save file', category: 'code', scope: 'editor', defaultBinding: 'Mod+S',
    allowInInput: true, allowInModal: false, repeatable: false,
    description: 'Save the file that is open in the code editor.',
    keywords: ['save', 'write', 'file', 'editor'],
  },
  {
    id: 'editor.run', title: 'Run current file', category: 'code', scope: 'editor', defaultBinding: 'Mod+Enter',
    allowInInput: true, allowInModal: false, repeatable: false,
    description: 'Run the file that is open in the code editor.',
    keywords: ['run', 'execute', 'editor', 'code'],
  },
  {
    id: 'editor.find', title: 'Find in file', category: 'code', scope: 'editor', defaultBinding: 'Mod+F',
    allowInInput: true, allowInModal: false, repeatable: false,
    description: 'Find text inside the file that is open in the code editor.',
    keywords: ['find', 'search', 'editor', 'in file'],
  },
  {
    id: 'game.play', title: 'Play or resume game', category: 'game', scope: 'game', defaultBinding: 'Mod+Enter',
    allowInInput: false, allowInModal: false, repeatable: false,
    description: 'Start or resume the game running in Game Studio.',
    keywords: ['play', 'resume', 'run', 'game'],
  },
  {
    id: 'game.pause', title: 'Pause game', category: 'game', scope: 'game', defaultBinding: 'Mod+Shift+P',
    allowInInput: false, allowInModal: false, repeatable: false,
    description: 'Pause the running game.',
    keywords: ['pause', 'game', 'stop'],
  },
  {
    id: 'game.restart', title: 'Restart game', category: 'game', scope: 'game', defaultBinding: 'Mod+Alt+R',
    allowInInput: false, allowInModal: false, repeatable: false,
    description: 'Restart the game from the beginning.',
    keywords: ['restart', 'reset', 'game'],
  },
  {
    id: 'shortcuts.show', title: 'Show keyboard shortcuts', category: 'help', scope: 'global', defaultBinding: 'Mod+/',
    allowInInput: true, allowInModal: false, repeatable: false,
    description: 'Open the live keyboard shortcut cheat sheet.',
    keywords: ['help', 'shortcuts', 'keyboard', 'cheatsheet', 'keys'],
  },
];

export const SHORTCUT_COMMANDS = Object.freeze(RAW_COMMANDS.map((raw) => Object.freeze({
  id: raw.id,
  title: raw.title,
  description: raw.description,
  category: raw.category,
  scope: raw.scope,
  defaultBinding: raw.defaultBinding,
  allowInInput: raw.allowInInput === true,
  allowInModal: raw.allowInModal === true,
  repeatable: raw.repeatable === true,
  keywords: Object.freeze([...(raw.keywords || [])]),
})));
export const SHORTCUT_COMMAND_IDS = Object.freeze(SHORTCUT_COMMANDS.map((command) => command.id));

const COMMAND_BY_ID = new Map(SHORTCUT_COMMANDS.map((command) => [command.id, command]));
const COMMAND_INDEX = new Map(SHORTCUT_COMMANDS.map((command, index) => [command.id, index]));
const CATEGORY_BY_ID = new Map(SHORTCUT_CATEGORIES.map((category) => [category.id, category]));

// ---------------------------------------------------------------------------
// Reserved combos (browser / OS owned on this platform)
// ---------------------------------------------------------------------------

const RESERVED_RAW = {
  mac: ['Mod+Q', 'Mod+W', 'Mod+T', 'Mod+N', 'Mod+Shift+N', 'Mod+Shift+T', 'Mod+Tab', 'Mod+Space', 'Mod+Alt+Escape',
    'Control+Mod+Q', 'Mod+Shift+3', 'Mod+Shift+4', 'Mod+Shift+5', 'Mod+L'],
  windows: ['Alt+F4', 'Alt+Tab', 'Control+W', 'Control+T', 'Control+N', 'Control+Shift+N', 'Control+Shift+T',
    'Control+Shift+Escape', 'Control+Alt+Delete', 'Control+L', 'F11', 'F12', 'Control+Shift+I', 'Control+Shift+J', 'Control+Shift+C'],
  linux: ['Alt+F4', 'Alt+Tab', 'Control+W', 'Control+T', 'Control+N', 'Control+Shift+N', 'Control+Shift+T',
    'Control+Alt+Delete', 'Control+L', 'F11', 'F12', 'Control+Shift+I', 'Control+Shift+J', 'Control+Shift+C', 'Super+L'],
  other: ['Alt+F4', 'Alt+Tab', 'Mod+W', 'Mod+T', 'Mod+N', 'Mod+Shift+N', 'Mod+Shift+T', 'Mod+L', 'F11', 'F12',
    'Control+Shift+I', 'Control+Shift+J', 'Control+Shift+C'],
};

/** Reserved combos in portable normal form, per platform. Curated, not exhaustive. */
export const RESERVED_COMBOS = Object.freeze(Object.fromEntries(PLATFORMS.map((platform) => [
  platform,
  Object.freeze(RESERVED_RAW[platform].map((combo) => parseComboInternal(combo, platform).combo)),
])));

const RESERVED_RESOLVED = new Map();
function reservedResolvedFor(platform) {
  let set = RESERVED_RESOLVED.get(platform);
  if (!set) {
    set = new Set(RESERVED_COMBOS[platform].map((combo) => resolveCombo(combo, platform)));
    RESERVED_RESOLVED.set(platform, set);
  }
  return set;
}

/** True when the combo is in the curated browser/OS reserved list for the platform. */
export function isReservedCombo(combo, platform = 'other') {
  const normalizedPlatform = normalizePlatform(platform);
  if (!normalizedPlatform) return false;
  const parsed = parseComboInternal(combo, normalizedPlatform);
  if (!parsed.ok) return false;
  return reservedResolvedFor(normalizedPlatform).has(parsed.resolved);
}

// ---------------------------------------------------------------------------
// Overrides + conflict helpers
// ---------------------------------------------------------------------------

function cloneOverrides(overrides) {
  const out = {};
  for (const [commandId, entry] of Object.entries(overrides || {})) {
    const copy = {};
    if (Object.prototype.hasOwnProperty.call(entry, 'binding')) copy.binding = entry.binding;
    if (Object.prototype.hasOwnProperty.call(entry, 'enabled')) copy.enabled = entry.enabled;
    out[commandId] = copy;
  }
  return out;
}

function effectiveBinding(overrides, command) {
  const entry = overrides[command.id];
  if (entry && Object.prototype.hasOwnProperty.call(entry, 'binding')) return entry.binding;
  return command.defaultBinding;
}

function effectiveEnabled(overrides, command) {
  return overrides[command.id]?.enabled !== false;
}

/** Set/replace one command's binding override (normalized: equal-to-default entries are dropped). */
function setOverrideBinding(overrides, command, binding) {
  const entry = { ...(overrides[command.id] || {}) };
  if (binding === command.defaultBinding) delete entry.binding;
  else entry.binding = binding;
  if (Object.keys(entry).length === 0) delete overrides[command.id];
  else overrides[command.id] = entry;
}

function setOverrideEnabled(overrides, command, enabled) {
  const entry = { ...(overrides[command.id] || {}) };
  if (enabled === false) entry.enabled = false;
  else delete entry.enabled;
  if (Object.keys(entry).length === 0) delete overrides[command.id];
  else overrides[command.id] = entry;
}

/** Validate + canonicalise a sparse overrides object. Throws ShortcutRegistryError('invalid-overrides'). */
function normalizeOverrides(input, platform) {
  if (input === undefined || input === null) return {};
  if (!isPlainObject(input)) {
    throw new ShortcutRegistryError('invalid-overrides', 'Shortcut overrides must be an object keyed by command id.', {
      errors: ['Shortcut overrides must be an object keyed by command id.'],
    });
  }
  const errors = [];
  const out = {};
  for (const [commandId, raw] of Object.entries(input)) {
    const command = COMMAND_BY_ID.get(commandId);
    if (!command) { errors.push(`Unknown shortcut command "${commandId}".`); continue; }
    if (!isPlainObject(raw)) { errors.push(`Override for "${commandId}" must be an object.`); continue; }
    for (const field of Object.keys(raw)) {
      if (field !== 'binding' && field !== 'enabled') errors.push(`Unknown override field "${field}" for "${commandId}".`);
    }
    const entry = {};
    if (Object.prototype.hasOwnProperty.call(raw, 'binding')) {
      const value = raw.binding;
      if (value === null) { if (command.defaultBinding !== null) entry.binding = null; }
      else if (typeof value !== 'string') errors.push(`Override binding for "${commandId}" must be a combo string or null.`);
      else {
        const validation = validateCombo(value, { platform, scope: command.scope });
        if (!validation.ok) errors.push(...validation.errors.map((error) => `Override binding for "${commandId}": ${error}`));
        else if (validation.combo !== command.defaultBinding) entry.binding = validation.combo;
      }
    }
    if (Object.prototype.hasOwnProperty.call(raw, 'enabled')) {
      if (typeof raw.enabled !== 'boolean') errors.push(`Override enabled for "${commandId}" must be a boolean.`);
      else if (raw.enabled === false) entry.enabled = false;
    }
    if (Object.keys(entry).length) out[commandId] = entry;
  }
  if (errors.length) throw new ShortcutRegistryError('invalid-overrides', errors.join(' '), { errors });
  return out;
}

function isShiftOverlap(comboA, comboB, platform) {
  const parsedA = parseComboInternal(comboA, platform);
  const parsedB = parseComboInternal(comboB, platform);
  if (!parsedA.ok || !parsedB.ok) return false;
  if (parsedA.key !== parsedB.key) return false;
  const withoutShift = (modifiers) => modifiers.filter((modifier) => modifier !== 'Shift').join(',');
  const baseA = withoutShift(parsedA.resolvedModifiers);
  const baseB = withoutShift(parsedB.resolvedModifiers);
  if (baseA !== baseB) return false;
  return parsedA.resolvedModifiers.includes('Shift') !== parsedB.resolvedModifiers.includes('Shift');
}

function makeCommandConflict(type, { command, combo, platform, other, otherCombo }) {
  const resolved = resolveCombo(combo, platform);
  return {
    id: `${type}:${command.id}:${other.id}:${resolved}`,
    type,
    severity: 'error',
    commandId: command.id,
    commandTitle: command.title,
    combo,
    resolved,
    scope: command.scope,
    existingCommandId: other.id,
    existingCommandTitle: other.title,
    existingCombo: otherCombo,
    existingResolved: resolveCombo(otherCombo, platform),
    existingScope: other.scope,
    decisions: ['replace', 'swap', 'cancel'],
    message: type === 'duplicate'
      ? `${combo} is already assigned to "${other.title}" in the ${other.scope} scope. Choose replace, swap or cancel.`
      : `${combo} overlaps "${other.title}" (${otherCombo}) in the ${other.scope} scope — it differs only by Shift. Choose replace, swap or cancel.`,
  };
}

function makeReservedConflict({ command, combo, platform }) {
  const resolved = resolveCombo(combo, platform);
  return {
    id: `reserved:${command.id}:reserved:${resolved}`,
    type: 'reserved',
    severity: 'warning',
    commandId: command.id,
    commandTitle: command.title,
    combo,
    resolved,
    scope: command.scope,
    existingCommandId: null,
    existingCommandTitle: null,
    existingCombo: null,
    existingResolved: null,
    existingScope: null,
    decisions: ['replace', 'cancel'],
    message: `${combo} is reserved by the browser or operating system on ${platform}. Choose replace to bind it anyway or cancel.`,
  };
}

function collectConflicts(overrides, command, combo, platform, { anyScope = false } = {}) {
  const conflicts = [];
  const resolved = resolveCombo(combo, platform);
  for (const other of SHORTCUT_COMMANDS) {
    if (other.id === command.id) continue;
    if (!effectiveEnabled(overrides, other)) continue;
    if (!anyScope && other.scope !== command.scope) continue;
    const otherCombo = effectiveBinding(overrides, other);
    if (otherCombo === null) continue;
    if (resolveCombo(otherCombo, platform) === resolved) {
      conflicts.push(makeCommandConflict('duplicate', { command, combo, platform, other, otherCombo }));
    } else if (isShiftOverlap(combo, otherCombo, platform)) {
      conflicts.push(makeCommandConflict('overlap', { command, combo, platform, other, otherCombo }));
    }
  }
  if (isReservedCombo(combo, platform)) conflicts.push(makeReservedConflict({ command, combo, platform }));
  return conflicts;
}

function detectConflictsIn(overrides, platform, anyScope = false) {
  const conflicts = [];
  const bound = [];
  for (const command of SHORTCUT_COMMANDS) {
    if (!effectiveEnabled(overrides, command)) continue;
    const binding = effectiveBinding(overrides, command);
    if (binding === null) continue;
    bound.push({ command, binding });
  }
  for (let i = 0; i < bound.length; i += 1) {
    const a = bound[i];
    for (let j = i + 1; j < bound.length; j += 1) {
      const b = bound[j];
      if (!anyScope && a.command.scope !== b.command.scope) continue;
      const resolvedA = resolveCombo(a.binding, platform);
      const resolvedB = resolveCombo(b.binding, platform);
      if (resolvedA === resolvedB) {
        conflicts.push(makeCommandConflict('duplicate', { command: a.command, combo: a.binding, platform, other: b.command, otherCombo: b.binding }));
      } else if (isShiftOverlap(a.binding, b.binding, platform)) {
        conflicts.push(makeCommandConflict('overlap', { command: a.command, combo: a.binding, platform, other: b.command, otherCombo: b.binding }));
      }
    }
    if (isReservedCombo(a.binding, platform)) conflicts.push(makeReservedConflict({ command: a.command, combo: a.binding, platform }));
  }
  return conflicts;
}

const blockingOnly = (conflicts) => conflicts.filter((conflict) => conflict.severity === 'error');

function describeCommand(command, overrides, platform) {
  const binding = effectiveBinding(overrides, command);
  const enabled = effectiveEnabled(overrides, command);
  const category = CATEGORY_BY_ID.get(command.category);
  const scopeInfo = SHORTCUT_SCOPES[command.scope];
  return {
    id: command.id,
    title: command.title,
    description: command.description,
    category: command.category,
    categoryLabel: category ? category.label : command.category,
    scope: command.scope,
    scopeLabel: scopeInfo.label,
    scopePriority: scopeInfo.priority,
    keywords: [...command.keywords],
    defaultBinding: command.defaultBinding,
    binding,
    resolved: binding === null ? null : resolveCombo(binding, platform),
    display: binding === null ? null : formatCombo(binding, { platform, style: 'display' }),
    text: binding === null ? null : formatCombo(binding, { platform, style: 'text' }),
    enabled,
    bound: binding !== null,
    customized: binding !== command.defaultBinding || !enabled,
    isDefault: binding === command.defaultBinding && enabled,
    allowInInput: command.allowInInput,
    allowInModal: command.allowInModal,
    repeatable: command.repeatable,
  };
}

function matchesQuery(record, query) {
  if (!query) return true;
  const terms = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = [
    record.id, record.title, record.description, record.category, record.categoryLabel,
    record.scope, record.scopeLabel, record.binding || '', record.resolved || '',
    record.display || '', record.text || '', ...record.keywords,
  ].join(' ').toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/**
 * One platform/device keymap. Immutable snapshots via `getState()`; every
 * mutation delegates to `this.#overrides` replacement and returns a result
 * object. Constructing with conflicting overrides throws
 * ShortcutRegistryError with `.code === 'conflicting-overrides'` and `.conflicts`.
 */
export class ShortcutRegistry {
  #platform;
  #deviceId;
  #overrides;

  constructor({ platform = detectPlatform(), deviceId = null, overrides = {} } = {}) {
    const normalizedPlatform = normalizePlatform(platform);
    if (!normalizedPlatform) {
      throw new ShortcutRegistryError('invalid-platform', `Unknown platform "${platform}". Use one of: ${PLATFORMS.join(', ')}.`);
    }
    this.#platform = normalizedPlatform;
    this.#deviceId = deviceId === null || deviceId === undefined ? null : String(deviceId);
    this.#overrides = normalizeOverrides(overrides, normalizedPlatform);
    const blocking = blockingOnly(detectConflictsIn(this.#overrides, this.#platform, false));
    if (blocking.length) {
      throw new ShortcutRegistryError('conflicting-overrides', `Shortcut overrides contain ${blocking.length} unresolved conflict(s).`, { conflicts: blocking });
    }
  }

  get platform() { return this.#platform; }
  get deviceId() { return this.#deviceId; }

  /** Deep-cloned, JSON-safe snapshot: platform, deviceId, overrides and effective command records. */
  getState() {
    return {
      format: SHORTCUT_STATE_FORMAT,
      version: 1,
      platform: this.#platform,
      deviceId: this.#deviceId,
      overrides: cloneOverrides(this.#overrides),
      commands: SHORTCUT_COMMANDS.map((command) => describeCommand(command, this.#overrides, this.#platform)),
    };
  }

  /** Sparse overrides only (copy). */
  getOverrides() { return cloneOverrides(this.#overrides); }

  /** Effective record for one command, or null when the id is unknown. */
  getCommand(commandId) {
    const command = COMMAND_BY_ID.get(commandId);
    return command ? describeCommand(command, this.#overrides, this.#platform) : null;
  }

  /** Filtered effective command records (catalog order). */
  listCommands({ category = null, scope = null, enabled = null, bound = null, query = '' } = {}) {
    const records = [];
    for (const command of SHORTCUT_COMMANDS) {
      const record = describeCommand(command, this.#overrides, this.#platform);
      if (category !== null && record.category !== category) continue;
      if (scope !== null && record.scope !== scope) continue;
      if (enabled !== null && record.enabled !== enabled) continue;
      if (bound !== null && record.bound !== bound) continue;
      if (!matchesQuery(record, query)) continue;
      records.push(record);
    }
    return records;
  }

  /** Categories in display order, with counts across the whole catalog. */
  listCategories() {
    const counts = new Map();
    for (const command of SHORTCUT_COMMANDS) {
      const entry = counts.get(command.category) || { total: 0, enabled: 0, bound: 0 };
      entry.total += 1;
      if (effectiveEnabled(this.#overrides, command)) entry.enabled += 1;
      if (effectiveBinding(this.#overrides, command) !== null) entry.bound += 1;
      counts.set(command.category, entry);
    }
    return SHORTCUT_CATEGORIES.map((category) => ({
      id: category.id,
      label: category.label,
      order: category.order,
      ...(counts.get(category.id) || { total: 0, enabled: 0, bound: 0 }),
    }));
  }

  // -- conflict inspection ---------------------------------------------------

  /**
   * Conflicts for binding `combo` to `commandId` right now (no mutation).
   * Throws ShortcutRegistryError('unknown-command' | 'invalid-combo') for bad input.
   * Default is contextual (same-scope). `{ anyScope: true }` also treats combos
   * used by commands in other scopes as conflicts.
   */
  findConflicts(commandId, combo, { anyScope = false } = {}) {
    const command = COMMAND_BY_ID.get(commandId);
    if (!command) throw new ShortcutRegistryError('unknown-command', `Unknown shortcut command "${commandId}".`);
    const validation = validateCombo(combo, { platform: this.#platform, scope: command.scope });
    if (!validation.ok) throw new ShortcutRegistryError('invalid-combo', validation.errors.join(' '), { errors: validation.errors });
    return collectConflicts(this.#overrides, command, validation.combo, this.#platform, { anyScope });
  }

  /**
   * All conflicts in the current keymap. Default mode is scope-aware
   * (duplicates/overlaps within a scope); reserved warnings are always listed.
   * `{ anyScope: true }` also reports cross-scope reuse of a combo.
   */
  detectConflicts({ anyScope = false } = {}) {
    return detectConflictsIn(this.#overrides, this.#platform, anyScope);
  }

  // -- resolution ------------------------------------------------------------

  /**
   * Resolve a key event (DOM-like object) or combo string against the active
   * scopes. Highest scope priority wins. Editable focus suppresses commands
   * without `allowInInput`; an open modal suppresses commands without
   * `allowInModal`; a held key (`event.repeat === true`) suppresses commands
   * without `repeatable`. Returns `{ matched, ... }`; on no match `reason` is
   * 'no-match' | 'suppressed' | 'invalid-combo' | 'unmapped-event' | 'invalid-input'.
   */
  resolve(input, { scopes = ['global'], editable = false } = {}) {
    let combo = null;
    let isRepeat = false;
    if (typeof input === 'string') {
      const validation = validateCombo(input, { platform: this.#platform });
      if (!validation.ok) return { matched: false, combo: null, resolved: null, reason: 'invalid-combo', errors: validation.errors, suppressed: [] };
      combo = validation.combo;
    } else if (input && typeof input === 'object') {
      combo = eventToCombo(input, { platform: this.#platform });
      if (!combo) return { matched: false, combo: null, resolved: null, reason: 'unmapped-event', suppressed: [] };
      isRepeat = input.repeat === true;
    } else {
      return { matched: false, combo: null, resolved: null, reason: 'invalid-input', suppressed: [] };
    }

    const requestedScopes = Array.isArray(scopes) ? scopes : ['global'];
    const activeScopes = [...new Set(requestedScopes.filter((scope) => Boolean(SHORTCUT_SCOPES[scope])))];
    if (!activeScopes.includes('global')) activeScopes.push('global');
    const resolved = resolveCombo(combo, this.#platform);
    const modalOpen = activeScopes.includes('modal');
    const candidates = [];
    const suppressed = [];

    for (const command of SHORTCUT_COMMANDS) {
      if (!activeScopes.includes(command.scope)) continue;
      if (!effectiveEnabled(this.#overrides, command)) continue;
      const binding = effectiveBinding(this.#overrides, command);
      if (binding === null) continue;
      if (resolveCombo(binding, this.#platform) !== resolved) continue;
      if (editable && !command.allowInInput) { suppressed.push({ commandId: command.id, reason: 'editable' }); continue; }
      if (modalOpen && !command.allowInModal) { suppressed.push({ commandId: command.id, reason: 'modal' }); continue; }
      if (isRepeat && !command.repeatable) { suppressed.push({ commandId: command.id, reason: 'repeat' }); continue; }
      candidates.push(command);
    }
    candidates.sort((a, b) => {
      const byPriority = SHORTCUT_SCOPES[b.scope].priority - SHORTCUT_SCOPES[a.scope].priority;
      return byPriority !== 0 ? byPriority : COMMAND_INDEX.get(a.id) - COMMAND_INDEX.get(b.id);
    });

    if (candidates.length === 0) {
      return {
        matched: false, combo, resolved, scopes: activeScopes, editable,
        reason: suppressed.length ? 'suppressed' : 'no-match', suppressed,
      };
    }
    const winner = candidates[0];
    const record = describeCommand(winner, this.#overrides, this.#platform);
    return {
      matched: true,
      commandId: winner.id,
      command: {
        id: winner.id, title: winner.title, description: winner.description,
        category: winner.category, categoryLabel: record.categoryLabel,
        scope: winner.scope, scopeLabel: record.scopeLabel, priority: record.scopePriority,
      },
      binding: record.binding,
      combo,
      resolved,
      display: record.display,
      text: record.text,
      scope: winner.scope,
      scopes: activeScopes,
      editable,
      alternatives: candidates.slice(1).map((command) => ({ commandId: command.id, scope: command.scope })),
      suppressed,
    };
  }

  // -- mutations -------------------------------------------------------------

  #success(changed, extra = {}) {
    return { ok: true, changed, ...extra, state: this.getState() };
  }

  #verifyNoBlocking(overrides, anyScope = false) {
    const blocking = blockingOnly(detectConflictsIn(overrides, this.#platform, anyScope));
    return blocking.length ? blocking : null;
  }

  /** Disable a command; its remembered binding stays for later re-enable. */
  disable(commandId) {
    const command = COMMAND_BY_ID.get(commandId);
    if (!command) return fail('unknown-command', { commandId, message: `Unknown shortcut command "${commandId}".` });
    if (!effectiveEnabled(this.#overrides, command)) return this.#success(false, { commandId });
    const next = cloneOverrides(this.#overrides);
    setOverrideEnabled(next, command, false);
    this.#overrides = next;
    return this.#success(true, { commandId });
  }

  /**
   * Enable a command. If its remembered binding conflicts with an active
   * command (or is reserved) an explicit `{ decision: 'replace' | 'cancel' }`
   * is required. Swap is not available here (there is no alternative binding
   * to hand over).
   */
  enable(commandId, { decision } = {}) {
    const command = COMMAND_BY_ID.get(commandId);
    if (!command) return fail('unknown-command', { commandId, message: `Unknown shortcut command "${commandId}".` });
    if (effectiveEnabled(this.#overrides, command)) return this.#success(false, { commandId });
    const next = cloneOverrides(this.#overrides);
    setOverrideEnabled(next, command, true);
    const binding = effectiveBinding(next, command);
    const conflicts = binding === null ? [] : collectConflicts(next, command, binding, this.#platform, {});
    if (conflicts.length === 0) {
      this.#overrides = next;
      return this.#success(true, { commandId });
    }
    if (!decision) return fail('conflict', { requiresDecision: true, commandId, combo: binding, conflicts, conflict: conflicts[0] });
    if (decision === 'cancel') return fail('cancelled', { commandId, combo: binding, conflicts, conflict: conflicts[0] });
    if (decision === 'swap') {
      return fail('invalid-decision', {
        commandId, conflicts, conflict: conflicts[0],
        message: 'Swap is not available when enabling a command; use replace or cancel.',
      });
    }
    if (decision !== 'replace') {
      return fail('invalid-decision', { commandId, message: `Unknown conflict decision "${decision}". Use replace or cancel.` });
    }
    for (const conflict of conflicts) {
      if (!conflict.existingCommandId) continue;
      setOverrideBinding(next, COMMAND_BY_ID.get(conflict.existingCommandId), null);
    }
    const remaining = this.#verifyNoBlocking(next, false);
    if (remaining) return fail('unresolved-conflict', { commandId, conflicts: remaining, conflict: remaining[0] });
    this.#overrides = next;
    return this.#success(true, { commandId, decision: 'replace', cleared: conflicts.filter((c) => c.existingCommandId).map((c) => c.existingCommandId) });
  }

  toggle(commandId, options = {}) {
    const command = COMMAND_BY_ID.get(commandId);
    if (!command) return fail('unknown-command', { commandId, message: `Unknown shortcut command "${commandId}".` });
    return effectiveEnabled(this.#overrides, command) ? this.disable(commandId) : this.enable(commandId, options);
  }

  /** Unbind a command (override binding:null). The command stays enabled. */
  clear(commandId) {
    const command = COMMAND_BY_ID.get(commandId);
    if (!command) return fail('unknown-command', { commandId, message: `Unknown shortcut command "${commandId}".` });
    if (effectiveBinding(this.#overrides, command) === null) return this.#success(false, { commandId });
    const next = cloneOverrides(this.#overrides);
    setOverrideBinding(next, command, null);
    this.#overrides = next;
    return this.#success(true, { commandId });
  }

  /**
   * Bind `combo` to a command. When the combo conflicts, no change is made and
   * `{ ok:false, code:'conflict', conflicts, conflict }` is returned; call again
   * with `decision`:
   *   replace — bind it, and clear the conflicting command(s)' bindings
   *   swap    — bind it, and give the single conflicting command the old binding
   *   cancel  — no-op
   * Reserved combos only accept replace (bind anyway, warning remains) or cancel.
   */
  reassign(commandId, combo, { decision, anyScope = false } = {}) {
    const command = COMMAND_BY_ID.get(commandId);
    if (!command) return fail('unknown-command', { commandId, message: `Unknown shortcut command "${commandId}".` });
    const validation = validateCombo(combo, { platform: this.#platform, scope: command.scope });
    if (!validation.ok) return fail('invalid-combo', { commandId, errors: validation.errors, message: validation.errors.join(' ') });
    const normalized = validation.combo;
    const currentBinding = effectiveBinding(this.#overrides, command);
    if (currentBinding === normalized) return this.#success(false, { commandId, binding: normalized });

    const conflicts = collectConflicts(this.#overrides, command, normalized, this.#platform, { anyScope });
    if (conflicts.length === 0) {
      const next = cloneOverrides(this.#overrides);
      setOverrideBinding(next, command, normalized);
      this.#overrides = next;
      return this.#success(true, { commandId, binding: normalized });
    }
    if (!decision) return fail('conflict', { requiresDecision: true, commandId, combo: normalized, conflicts, conflict: conflicts[0] });
    if (decision === 'cancel') return fail('cancelled', { commandId, combo: normalized, conflicts, conflict: conflicts[0] });

    const commandConflicts = conflicts.filter((conflict) => conflict.existingCommandId);
    const reservedConflicts = conflicts.filter((conflict) => conflict.type === 'reserved');

    if (decision === 'replace') {
      const next = cloneOverrides(this.#overrides);
      for (const conflict of commandConflicts) setOverrideBinding(next, COMMAND_BY_ID.get(conflict.existingCommandId), null);
      setOverrideBinding(next, command, normalized);
      // Verify the candidate only: with anyScope, the untouched keymap may contain
      // legitimate cross-scope duplicates (e.g. Escape in dialog + composer).
      const remaining = blockingOnly(collectConflicts(next, command, normalized, this.#platform, { anyScope }));
      if (remaining.length) return fail('unresolved-conflict', { commandId, conflicts: remaining, conflict: remaining[0] });
      this.#overrides = next;
      return this.#success(true, {
        commandId, binding: normalized, decision: 'replace',
        cleared: commandConflicts.map((conflict) => conflict.existingCommandId),
      });
    }
    if (decision === 'swap') {
      if (reservedConflicts.length || commandConflicts.length !== 1) {
        return fail('invalid-decision', {
          commandId, conflicts, conflict: conflicts[0],
          message: 'Swap needs exactly one conflicting command and no reserved-combo conflict.',
        });
      }
      const other = COMMAND_BY_ID.get(commandConflicts[0].existingCommandId);
      const next = cloneOverrides(this.#overrides);
      setOverrideBinding(next, other, currentBinding);
      setOverrideBinding(next, command, normalized);
      const remaining = blockingOnly([
        ...collectConflicts(next, command, normalized, this.#platform, { anyScope }),
        ...(currentBinding === null ? [] : collectConflicts(next, other, currentBinding, this.#platform, { anyScope })),
      ]);
      if (remaining.length) return fail('invalid-decision', { commandId, conflicts: remaining, conflict: remaining[0], message: 'Swapping these bindings would leave another conflict.' });
      this.#overrides = next;
      return this.#success(true, { commandId, binding: normalized, decision: 'swap', swappedWith: other.id });
    }
    return fail('invalid-decision', { commandId, message: `Unknown conflict decision "${decision}". Use replace, swap or cancel.` });
  }

  /**
   * Restore one command to its platform default (removing its binding and
   * enabled overrides). Conflicts with other commands need a decision.
   */
  restoreCommand(commandId, { decision } = {}) {
    const command = COMMAND_BY_ID.get(commandId);
    if (!command) return fail('unknown-command', { commandId, message: `Unknown shortcut command "${commandId}".` });
    const hadOverride = Object.prototype.hasOwnProperty.call(this.#overrides, commandId);
    const next = cloneOverrides(this.#overrides);
    delete next[commandId];
    const defaultBinding = command.defaultBinding;
    if (defaultBinding !== null) {
      const validation = validateCombo(defaultBinding, { platform: this.#platform, scope: command.scope });
      if (!validation.ok) return fail('invalid-default', { commandId, errors: validation.errors, message: validation.errors.join(' ') });
    }
    if (defaultBinding === null) {
      if (!hadOverride) return this.#success(false, { commandId });
      this.#overrides = next;
      return this.#success(true, { commandId, binding: null });
    }
    const conflicts = collectConflicts(next, command, defaultBinding, this.#platform, {});
    if (conflicts.length === 0) {
      if (!hadOverride) return this.#success(false, { commandId, binding: defaultBinding });
      this.#overrides = next;
      return this.#success(true, { commandId, binding: defaultBinding });
    }
    if (!decision) return fail('conflict', { requiresDecision: true, commandId, combo: defaultBinding, conflicts, conflict: conflicts[0] });
    if (decision === 'cancel') return fail('cancelled', { commandId, combo: defaultBinding, conflicts, conflict: conflicts[0] });
    const previousBinding = effectiveBinding(this.#overrides, command);
    const commandConflicts = conflicts.filter((conflict) => conflict.existingCommandId);
    const reservedConflicts = conflicts.filter((conflict) => conflict.type === 'reserved');
    if (decision === 'replace') {
      for (const conflict of commandConflicts) setOverrideBinding(next, COMMAND_BY_ID.get(conflict.existingCommandId), null);
      const remaining = this.#verifyNoBlocking(next, false);
      if (remaining) return fail('unresolved-conflict', { commandId, conflicts: remaining, conflict: remaining[0] });
      this.#overrides = next;
      return this.#success(true, {
        commandId, binding: defaultBinding, decision: 'replace',
        cleared: commandConflicts.map((conflict) => conflict.existingCommandId),
      });
    }
    if (decision === 'swap') {
      if (reservedConflicts.length || commandConflicts.length !== 1 || previousBinding === defaultBinding) {
        return fail('invalid-decision', {
          commandId, conflicts, conflict: conflicts[0],
          message: 'Swap needs a different previous binding, exactly one conflicting command and no reserved-combo conflict.',
        });
      }
      const other = COMMAND_BY_ID.get(commandConflicts[0].existingCommandId);
      setOverrideBinding(next, other, previousBinding);
      const remaining = this.#verifyNoBlocking(next, false);
      if (remaining) return fail('invalid-decision', { commandId, conflicts: remaining, conflict: remaining[0], message: 'Swapping these bindings would leave another conflict.' });
      this.#overrides = next;
      return this.#success(true, { commandId, binding: defaultBinding, decision: 'swap', swappedWith: other.id });
    }
    return fail('invalid-decision', { commandId, message: `Unknown conflict decision "${decision}". Use replace, swap or cancel.` });
  }

  /**
   * Restore every command in a category to defaults. Conflicts with bindings
   * outside the category need `{ decision: 'replace' | 'cancel' }`.
   */
  restoreCategory(categoryId, { decision } = {}) {
    const category = CATEGORY_BY_ID.get(categoryId);
    const members = SHORTCUT_COMMANDS.filter((command) => command.category === categoryId);
    if (!category || members.length === 0) {
      return fail('unknown-category', { category: categoryId, message: `Unknown shortcut category "${categoryId}".` });
    }
    const next = cloneOverrides(this.#overrides);
    let hadOverride = false;
    for (const command of members) {
      if (Object.prototype.hasOwnProperty.call(next, command.id)) hadOverride = true;
      delete next[command.id];
    }
    const blocking = blockingOnly(detectConflictsIn(next, this.#platform, false));
    if (blocking.length === 0) {
      if (!hadOverride) return this.#success(false, { category: categoryId });
      this.#overrides = next;
      return this.#success(true, { category: categoryId });
    }
    const memberIds = new Set(members.map((command) => command.id));
    // A conflict entirely inside the category means the defaults themselves clash.
    const internal = blocking.filter((conflict) => memberIds.has(conflict.commandId) && memberIds.has(conflict.existingCommandId));
    if (internal.length) return fail('defaults-conflict', { category: categoryId, conflicts: internal, conflict: internal[0] });
    if (!decision) return fail('conflict', { requiresDecision: true, category: categoryId, conflicts: blocking, conflict: blocking[0] });
    if (decision === 'cancel') return fail('cancelled', { category: categoryId, conflicts: blocking, conflict: blocking[0] });
    if (decision === 'swap') {
      return fail('invalid-decision', { category: categoryId, conflicts: blocking, conflict: blocking[0], message: 'Swap is not supported when restoring a category; use replace or cancel.' });
    }
    if (decision !== 'replace') return fail('invalid-decision', { category: categoryId, message: `Unknown conflict decision "${decision}". Use replace or cancel.` });
    const cleared = [];
    for (const conflict of blocking) {
      const outsideId = memberIds.has(conflict.commandId) ? conflict.existingCommandId : conflict.commandId;
      if (!outsideId || memberIds.has(outsideId)) continue;
      setOverrideBinding(next, COMMAND_BY_ID.get(outsideId), null);
      cleared.push(outsideId);
    }
    const remaining = this.#verifyNoBlocking(next, false);
    if (remaining) return fail('unresolved-conflict', { category: categoryId, conflicts: remaining, conflict: remaining[0] });
    this.#overrides = next;
    return this.#success(true, { category: categoryId, decision: 'replace', cleared });
  }

  /** Restore every command to platform defaults and clear all overrides. */
  restoreDefaults() {
    const changed = Object.keys(this.#overrides).length > 0;
    if (changed) this.#overrides = {};
    return this.#success(changed);
  }

  // -- versioned keymap export / import ---------------------------------------

  /**
   * Versioned, portable keymap document. Deterministic unless `exportedAt` is
   * supplied. `bindings` contains every command id (portable combo or null);
   * `disabled` lists disabled ids in catalog order.
   */
  exportKeymap({ exportedAt } = {}) {
    const bindings = {};
    for (const command of SHORTCUT_COMMANDS) bindings[command.id] = effectiveBinding(this.#overrides, command);
    const disabled = SHORTCUT_COMMANDS.filter((command) => !effectiveEnabled(this.#overrides, command)).map((command) => command.id);
    const doc = {
      format: SHORTCUT_KEYMAP_FORMAT,
      version: SHORTCUT_KEYMAP_VERSION,
      platform: this.#platform,
      bindings,
      disabled,
    };
    if (exportedAt !== undefined) {
      const date = exportedAt instanceof Date ? exportedAt : new Date(exportedAt);
      if (Number.isNaN(date.getTime())) throw new ShortcutRegistryError('invalid-exported-at', 'exportedAt must be an ISO date string or a Date.');
      doc.exportedAt = date.toISOString();
    }
    return doc;
  }

  /**
   * Replace this registry's overrides from a versioned keymap document.
   * `strict: true` turns unknown command ids into errors (default: warning).
   * Duplicate/overlap conflicts make the import fail atomically with
   * `{ code: 'conflicting-keymap', conflicts }`; reserved combos import with a
   * warning. Missing known command ids fall back to platform defaults.
   */
  importKeymap(doc, { strict = false } = {}) {
    if (!isPlainObject(doc)) return fail('invalid-keymap', { errors: ['Keymap must be an object.'], warnings: [] });
    const errors = [];
    const warnings = [];
    const unknownCommands = [];
    if (doc.format !== SHORTCUT_KEYMAP_FORMAT) errors.push(`Unsupported keymap format "${doc.format}". Expected "${SHORTCUT_KEYMAP_FORMAT}".`);
    if (doc.version !== SHORTCUT_KEYMAP_VERSION) errors.push(`Unsupported keymap version "${doc.version}". This runtime reads version ${SHORTCUT_KEYMAP_VERSION}.`);
    if (typeof doc.platform !== 'string' || !PLATFORMS.includes(doc.platform)) errors.push(`Keymap platform must be one of: ${PLATFORMS.join(', ')}.`);
    if (!isPlainObject(doc.bindings)) errors.push('Keymap "bindings" must be an object keyed by command id.');
    if (doc.disabled !== undefined && !Array.isArray(doc.disabled)) errors.push('Keymap "disabled" must be an array of command ids.');
    if (errors.length) return fail('invalid-keymap', { errors, warnings });

    const normalizedBindings = {};
    for (const [commandId, rawCombo] of Object.entries(doc.bindings)) {
      const command = COMMAND_BY_ID.get(commandId);
      if (!command) {
        unknownCommands.push(commandId);
        if (strict) errors.push(`Unknown command id "${commandId}" in keymap bindings.`);
        else warnings.push(`Unknown command id "${commandId}" in keymap bindings was skipped.`);
        continue;
      }
      if (rawCombo === null) { normalizedBindings[commandId] = null; continue; }
      if (typeof rawCombo !== 'string') { errors.push(`Binding for "${commandId}" must be a combo string or null.`); continue; }
      const validation = validateCombo(rawCombo, { platform: this.#platform, scope: command.scope });
      if (!validation.ok) { errors.push(`Invalid binding for "${commandId}": ${validation.errors.join(' ')}`); continue; }
      normalizedBindings[commandId] = validation.combo;
    }
    const disabled = new Set();
    if (Array.isArray(doc.disabled)) {
      for (const commandId of doc.disabled) {
        if (typeof commandId !== 'string' || !COMMAND_BY_ID.has(commandId)) {
          if (strict) errors.push(`Unknown command id "${commandId}" in keymap disabled list.`);
          else warnings.push(`Unknown command id "${String(commandId)}" in keymap disabled list was skipped.`);
          continue;
        }
        disabled.add(commandId);
      }
    }
    if (doc.platform !== this.#platform) {
      warnings.push(`Keymap was exported on ${doc.platform}; importing on ${this.#platform}. Portable Mod bindings follow ${this.#platform}.`);
    }
    if (errors.length) return fail('invalid-keymap', { errors, warnings, unknownCommands });

    const overrides = {};
    for (const [commandId, binding] of Object.entries(normalizedBindings)) {
      if (binding !== COMMAND_BY_ID.get(commandId).defaultBinding) overrides[commandId] = { binding };
    }
    for (const commandId of disabled) overrides[commandId] = { ...(overrides[commandId] || {}), enabled: false };

    let candidate;
    try {
      candidate = new ShortcutRegistry({ platform: this.#platform, deviceId: this.#deviceId, overrides });
    } catch (error) {
      if (error instanceof ShortcutRegistryError && error.code === 'conflicting-overrides') {
        const blocking = blockingOnly(error.conflicts || []);
        return fail('conflicting-keymap', {
          errors: blocking.map((conflict) => conflict.message), conflicts: blocking, conflict: blocking[0], warnings, unknownCommands,
        });
      }
      const details = error instanceof ShortcutRegistryError ? (error.errors || [error.message]) : [String(error?.message || error)];
      return fail('invalid-keymap', { errors: details, warnings, unknownCommands });
    }
    const changed = JSON.stringify(this.#overrides) !== JSON.stringify(candidate.#overrides);
    this.#overrides = candidate.#overrides;
    return { ok: true, changed, warnings, unknownCommands, state: this.getState() };
  }

  /** Convenience: compile a keymap document into a fresh registry without touching this one. */
  static fromKeymap(doc, { platform = undefined, deviceId = null, strict = false } = {}) {
    const docPlatform = isPlainObject(doc) && typeof doc.platform === 'string' ? normalizePlatform(doc.platform) : null;
    const registry = new ShortcutRegistry({ platform: platform ?? docPlatform ?? detectPlatform(), deviceId });
    const result = registry.importKeymap(doc, { strict });
    if (!result.ok) throw new ShortcutRegistryError(result.code, (result.errors || ['Keymap import failed.']).join(' '), result);
    return registry;
  }

  // -- live cheat sheet -------------------------------------------------------

  /**
   * Live cheat-sheet data derived from the current state on every call.
   * Filter by `query` (all terms, case-insensitive), `category`, `scope`;
   * `includeDisabled` defaults true. When `activeScopes` is supplied each
   * command also gets `available: boolean` using the same guards as resolve().
   */
  cheatSheet({ query = '', category = null, scope = null, includeDisabled = true, activeScopes = null, editable = false } = {}) {
    const scopes = Array.isArray(activeScopes) ? activeScopes.filter((entry) => Boolean(SHORTCUT_SCOPES[entry])) : null;
    const modalOpen = scopes ? scopes.includes('modal') : false;
    const sections = [];
    let total = 0;
    let enabledCount = 0;
    let disabledCount = 0;
    let unboundCount = 0;
    for (const categoryInfo of SHORTCUT_CATEGORIES) {
      if (category !== null && categoryInfo.id !== category) continue;
      const commands = [];
      for (const command of SHORTCUT_COMMANDS) {
        if (command.category !== categoryInfo.id) continue;
        if (scope !== null && command.scope !== scope) continue;
        const record = describeCommand(command, this.#overrides, this.#platform);
        if (!includeDisabled && !record.enabled) continue;
        if (!matchesQuery(record, query)) continue;
        if (scopes) {
          record.available = scopes.includes(record.scope) && record.enabled && record.bound
            && (!editable || record.allowInInput) && (!modalOpen || record.allowInModal);
        } else {
          record.available = null;
        }
        commands.push(record);
        if (record.enabled) enabledCount += 1; else disabledCount += 1;
        if (!record.bound) unboundCount += 1;
        total += 1;
      }
      if (commands.length) sections.push({ id: categoryInfo.id, label: categoryInfo.label, order: categoryInfo.order, count: commands.length, commands });
    }
    const conflicts = this.detectConflicts();
    return {
      format: SHORTCUT_CHEATSHEET_FORMAT,
      version: 1,
      platform: this.#platform,
      query: String(query ?? ''),
      total,
      catalogTotal: SHORTCUT_COMMANDS.length,
      enabledCount,
      disabledCount,
      unboundCount,
      blockingConflictCount: blockingOnly(conflicts).length,
      sections,
      conflicts,
    };
  }
}

/** Factory alias matching the rest of the local runtime. */
export function createShortcutRegistry(options = {}) {
  return new ShortcutRegistry(options);
}

// ---------------------------------------------------------------------------
// Platform / device override persistence model
// ---------------------------------------------------------------------------

/**
 * Preferences document (version 1):
 *   { format: 'shall-shortcut-preferences', version: 1,
 *     devices: [{ platform, deviceId, overrides }, ...] }
 * Sparse overrides use the same shape as ShortcutRegistry's overrides.
 */
export function createShortcutPreferences() {
  return { format: SHORTCUT_PREFERENCES_FORMAT, version: SHORTCUT_PREFERENCES_VERSION, devices: [] };
}

function canonicalPlatform(value) {
  return typeof value === 'string' && PLATFORMS.includes(value) ? value : null;
}

function deviceEntrySort(a, b) {
  const byPlatform = PLATFORMS.indexOf(a.platform) - PLATFORMS.indexOf(b.platform);
  if (byPlatform !== 0) return byPlatform;
  if (a.deviceId === b.deviceId) return 0;
  return a.deviceId < b.deviceId ? -1 : 1;
}

function normalizePreferences(input) {
  const errors = [];
  if (!isPlainObject(input)) throw new ShortcutRegistryError('invalid-preferences', 'Shortcut preferences must be an object.', { errors: ['Shortcut preferences must be an object.'] });
  if (input.format !== SHORTCUT_PREFERENCES_FORMAT) errors.push(`Unsupported preferences format "${input.format}". Expected "${SHORTCUT_PREFERENCES_FORMAT}".`);
  if (input.version !== SHORTCUT_PREFERENCES_VERSION) errors.push(`Unsupported preferences version "${input.version}". This runtime reads version ${SHORTCUT_PREFERENCES_VERSION}.`);
  if (!Array.isArray(input.devices)) errors.push('Preferences "devices" must be an array.');
  const devices = [];
  const seen = new Set();
  if (Array.isArray(input.devices)) {
    input.devices.forEach((raw, index) => {
      if (!isPlainObject(raw)) { errors.push(`devices[${index}] must be an object.`); return; }
      const platform = canonicalPlatform(raw.platform);
      if (!platform) { errors.push(`devices[${index}].platform must be one of: ${PLATFORMS.join(', ')}.`); return; }
      const deviceId = raw.deviceId === undefined ? DEFAULT_DEVICE_ID : raw.deviceId;
      if (typeof deviceId !== 'string' || deviceId.trim() === '') { errors.push(`devices[${index}].deviceId must be a non-empty string.`); return; }
      let overrides;
      try {
        overrides = normalizeOverrides(raw.overrides ?? {}, platform);
      } catch (error) {
        const details = error instanceof ShortcutRegistryError ? (error.errors || [error.message]) : [String(error?.message || error)];
        errors.push(...details.map((detail) => `devices[${index}] (${platform}/${deviceId}): ${detail}`));
        return;
      }
      const key = `${platform}\u0000${deviceId}`;
      if (seen.has(key)) { errors.push(`Duplicate device preferences for ${platform}/${deviceId}.`); return; }
      seen.add(key);
      devices.push({ platform, deviceId, overrides });
    });
  }
  if (errors.length) throw new ShortcutRegistryError('invalid-preferences', errors.join(' '), { errors });
  devices.sort(deviceEntrySort);
  for (const device of devices) {
    try {
      new ShortcutRegistry({ platform: device.platform, deviceId: device.deviceId, overrides: device.overrides });
    } catch (error) {
      errors.push(`Device preferences for ${device.platform}/${device.deviceId} are invalid: ${error.message}`);
    }
  }
  if (errors.length) throw new ShortcutRegistryError('invalid-preferences', errors.join(' '), { errors });
  return { format: SHORTCUT_PREFERENCES_FORMAT, version: SHORTCUT_PREFERENCES_VERSION, devices };
}

function clonePreferenceDevices(preferences) {
  return preferences.devices.map((device) => ({
    platform: device.platform,
    deviceId: device.deviceId,
    overrides: cloneOverrides(device.overrides),
  }));
}

/** Validate a preferences document without throwing. */
export function validateShortcutPreferences(preferences) {
  try { normalizePreferences(preferences); return { ok: true, errors: [] }; }
  catch (error) { return { ok: false, errors: error instanceof ShortcutRegistryError ? (error.errors || [error.message]) : [String(error?.message || error)] }; }
}

/** All device override entries, sorted by platform then device id. */
export function listDeviceOverrides(preferences) {
  return clonePreferenceDevices(normalizePreferences(preferences));
}

/** One device's entry `{ platform, deviceId, overrides }`, or null. */
export function getDeviceOverrides(preferences, { platform, deviceId = DEFAULT_DEVICE_ID } = {}) {
  const canonical = canonicalPlatform(platform);
  if (!canonical) throw new ShortcutRegistryError('invalid-platform', `Unknown platform "${platform}". Use one of: ${PLATFORMS.join(', ')}.`);
  const doc = normalizePreferences(preferences);
  const entry = doc.devices.find((device) => device.platform === canonical && device.deviceId === deviceId);
  return entry ? { platform: entry.platform, deviceId: entry.deviceId, overrides: cloneOverrides(entry.overrides) } : null;
}

/** Pure update: store overrides for one platform/device. Empty overrides remove the entry. */
export function setDeviceOverrides(preferences, { platform, deviceId = DEFAULT_DEVICE_ID, overrides = {} } = {}) {
  const canonical = canonicalPlatform(platform);
  if (!canonical) throw new ShortcutRegistryError('invalid-platform', `Unknown platform "${platform}". Use one of: ${PLATFORMS.join(', ')}.`);
  if (typeof deviceId !== 'string' || deviceId.trim() === '') throw new ShortcutRegistryError('invalid-device', 'deviceId must be a non-empty string.');
  const base = normalizePreferences(preferences);
  const normalized = normalizeOverrides(overrides ?? {}, canonical);
  const remaining = base.devices.filter((device) => !(device.platform === canonical && device.deviceId === deviceId));
  if (Object.keys(normalized).length) remaining.push({ platform: canonical, deviceId, overrides: normalized });
  remaining.sort(deviceEntrySort);
  return normalizePreferences({ format: SHORTCUT_PREFERENCES_FORMAT, version: SHORTCUT_PREFERENCES_VERSION, devices: remaining });
}

/** Pure update: drop one device's overrides. */
export function removeDeviceOverrides(preferences, { platform, deviceId = DEFAULT_DEVICE_ID } = {}) {
  const canonical = canonicalPlatform(platform);
  if (!canonical) throw new ShortcutRegistryError('invalid-platform', `Unknown platform "${platform}". Use one of: ${PLATFORMS.join(', ')}.`);
  const base = normalizePreferences(preferences);
  const remaining = base.devices.filter((device) => !(device.platform === canonical && device.deviceId === deviceId));
  return normalizePreferences({ format: SHORTCUT_PREFERENCES_FORMAT, version: SHORTCUT_PREFERENCES_VERSION, devices: remaining });
}

/** Build the registry for one platform/device from a preferences document (defaults when absent). */
export function registryForDevice(preferences, { platform = detectPlatform(), deviceId = DEFAULT_DEVICE_ID } = {}) {
  const canonical = canonicalPlatform(platform);
  if (!canonical) throw new ShortcutRegistryError('invalid-platform', `Unknown platform "${platform}". Use one of: ${PLATFORMS.join(', ')}.`);
  const entry = getDeviceOverrides(preferences, { platform: canonical, deviceId });
  return new ShortcutRegistry({ platform: canonical, deviceId, overrides: entry ? entry.overrides : {} });
}

/** Save a registry's overrides into the preferences document for its platform/device. */
export function saveRegistryForDevice(preferences, registry, { platform = registry.platform, deviceId = registry.deviceId ?? DEFAULT_DEVICE_ID } = {}) {
  return setDeviceOverrides(preferences, { platform, deviceId, overrides: registry.getOverrides() });
}

/** Deterministic, pretty-printed JSON string (throws on invalid preferences). */
export function serializePreferences(preferences) {
  return `${JSON.stringify(normalizePreferences(preferences), null, 2)}\n`;
}

/** Parse + validate a preferences JSON string. Throws ShortcutRegistryError('invalid-preferences'). */
export function deserializePreferences(json) {
  if (typeof json !== 'string') throw new ShortcutRegistryError('invalid-preferences', 'Shortcut preferences JSON must be a string.', { errors: ['Shortcut preferences JSON must be a string.'] });
  let parsed;
  try { parsed = JSON.parse(json); }
  catch (error) { throw new ShortcutRegistryError('invalid-preferences', `Shortcut preferences are not valid JSON: ${error.message}`, { errors: [error.message] }); }
  return normalizePreferences(parsed);
}

/**
 * Optional localStorage-compatible adapter. `storage` is any object with
 * `getItem(key) → string|null` and `setItem(key, value)`; the module never
 * reaches for a global. `load()` throws on corrupt JSON/schema; catch and
 * fall back to `createShortcutPreferences()` in the caller if desired.
 */
export function createShortcutPreferencesStore({ storage, key = SHORTCUT_PREFERENCES_KEY } = {}) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
    throw new ShortcutRegistryError('invalid-storage', 'storage must provide getItem(key) and setItem(key, value).');
  }
  return {
    key,
    load() {
      const raw = storage.getItem(key);
      if (raw === null || raw === undefined || raw === '') return createShortcutPreferences();
      return deserializePreferences(raw);
    },
    save(preferences) {
      const json = serializePreferences(preferences);
      storage.setItem(key, json);
      return json;
    },
    loadRegistry(options = {}) {
      return registryForDevice(this.load(), options);
    },
    saveRegistry(registry, options = {}) {
      const next = saveRegistryForDevice(this.load(), registry, options);
      this.save(next);
      return next;
    },
  };
}
