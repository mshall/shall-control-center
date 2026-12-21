# V6.2 Keyboard Shortcut Command Registry — pure, isolated module

**Status:** BUILT · FIXTURE_TESTED (scoped unit tests only; not merged, no UI/HTTP wiring in this workstream)
**Branch:** `swarm/v62-shortcuts` · **Base:** `57cd51b` (feat(v6): export real Godot reference game as macOS app)
**Scope files (only):**
- `apps/local-runtime/src/shortcuts.js` — new, 0 imports, no DOM/global storage requirement
- `apps/local-runtime/test/v62-shortcuts.test.js` — new, 30 `node:test` cases
- `docs/implementation/workstreams/v62-shortcuts.md` — this handoff

## What landed

A self-contained keyboard-shortcut *command registry* for the V6 unified shell. It owns
stable command ids, platform defaults (`Mod` = Meta on macOS, Control elsewhere), scopes and
focus priority, user overrides (enable / disable / clear / reassign / restore one, category,
all defaults), scope-aware conflict detection with replace / swap / cancel decisions,
versioned keymap import/export, live cheat-sheet data, and a platform + device override
persistence model with serialization helpers. It does not touch the DOM, the server, the DB,
`app.js`, `v3-client.js`, `shell.js`, existing docs or migrations.

## Model

```js
// Registry state = platform + deviceId + sparse overrides
{ platform: 'mac', deviceId: null /* or 'external-keyboard' */,
  overrides: { 'palette.open': { binding: 'Mod+J' }, 'theme.toggle': { enabled: false } } }
```

- **Bindings are portable**: `Mod` is stored as `Mod` and resolved at dispatch time
  (`resolveCombo('Mod+K','mac') === 'Meta+K'`, `…'windows' === 'Control+K'`). `Control` on mac
  and `Meta` on non-mac stay distinct modifiers. Combos are canonical strings
  (`Mod+Shift+P`); parsing is case-insensitive and accepts aliases (`cmd`, `ctrl`, `option`,
  `esc`, `return`, `plus`, `comma`, arrows, F1–F24, …).
- **Overrides are sparse**: only differences from the platform default are stored
  (`binding: null` = explicitly unbound, `enabled: false` = disabled with the binding
  remembered). An override equal to the default is normalised away.
- **Invalid input never mutates**: every mutation returns `{ ok:true, changed, state }` or
  `{ ok:false, code, ... }` and leaves the registry untouched. `state` is a deep-cloned
  snapshot from `getState()`.
- **Invariant**: a registry never contains a blocking (duplicate/overlap) conflict.
  Reserved-combo conflicts are warnings only and may persist after an explicit `replace`.

## Default command catalog — 21 commands, 6 categories

Ids are the stable API (do not rename). Defaults use `Mod`; resolved per platform. All
defaults are valid, conflict-free and not reserved on all four platforms.

| ID | Title | Scope | Default | allowInInput | allowInModal |
| --- | --- | --- | --- | --- | --- |
| `palette.open` | Open command palette | global | `Mod+K` | yes | no |
| `search.open` | Search workspace | global | `Mod+Shift+F` | yes | no |
| `view.chat` | Switch to Chat | global | `Mod+Alt+1` | yes | no |
| `view.code` | Switch to Code | global | `Mod+Alt+2` | yes | no |
| `view.gameStudio` | Switch to Game Studio | global | `Mod+Alt+3` | yes | no |
| `modal.close` | Close dialog | modal | `Escape` | yes | yes |
| `palette.close` | Close command palette | palette | `Escape` | yes | no |
| `sidebar.toggle` | Toggle sidebar | global | `Mod+B` | no | no |
| `theme.toggle` | Toggle light / dark theme | global | `Mod+Alt+T` | yes | yes |
| `chat.new` | New chat | global | `Mod+Alt+N` | yes | no |
| `composer.focus` | Focus composer | global | `Mod+Alt+C` | yes | no |
| `composer.submit` | Send prompt | composer | `Mod+Enter` | yes | no |
| `composer.newline` | Insert a new line in the composer | composer | `Shift+Enter` | yes | no (repeatable) |
| `chat.stop` | Stop the active response | composer | `Escape` | yes | no |
| `editor.save` | Save file | editor | `Mod+S` | yes | no |
| `editor.run` | Run current file | editor | `Mod+Enter` | yes | no |
| `editor.find` | Find in file | editor | `Mod+F` | yes | no |
| `game.play` | Play or resume game | game | `Mod+Enter` | no | no |
| `game.pause` | Pause game | game | `Mod+Shift+P` | no | no |
| `game.restart` | Restart game | game | `Mod+Alt+R` | no | no |
| `shortcuts.show` | Show keyboard shortcuts | global | `Mod+/` | yes | no |

Categories (display order): `navigation` (Navigation & palette), `workspace`
(Layout & appearance), `chat` (Chat & composer), `code` (Code editor), `game`
(Game Studio), `help` (Help). Each command also carries `title`, `description`, `keywords`,
`repeatable`, `allowInInput`, `allowInModal`. `SHORTCUT_COMMANDS` (and nested arrays) is frozen.

## Scopes & focus priority

| Scope | Priority | Meaning |
| --- | --- | --- |
| `global` | 0 | always applicable |
| `game` | 10 | Game Studio surface has focus |
| `editor` | 20 | Code editor has focus |
| `composer` | 30 | composer / chat input has focus |
| `modal` | 40 | dialog is open |
| `palette` | 50 | command palette is open |

`resolve(eventOrCombo, { scopes = ['global'], editable = false })` matches the combo against
every scope in `scopes` and returns the highest-priority eligible command. If several scopes
are eligible and bind the same combo, the higher priority wins; the losers are returned in
`alternatives`. Guards, applied before candidates are chosen:

| Context | Effect |
| --- | --- |
| `editable: true` | suppress commands with `allowInInput: false` |
| `'modal'` in `scopes` | suppress commands with `allowInModal: false` |
| `event.repeat === true` | suppress commands with `repeatable: false` |
| command disabled or unbound | not a candidate (a lower scope may then match) |

`buildActiveScopes({ focus, modalOpen, paletteOpen })` builds the *current keyboard layer*:
an open palette ⇒ `['palette','global']`, an open dialog ⇒ `['modal','global']`, otherwise the
focused leaf (`composer` | `editor` | `game`) + `global`, or `['global']`. Passing a larger
array to `resolve()` (e.g. `['palette','composer','global']`) is allowed and still resolves by
priority; that is how the defaults make `Escape` (palette / composer) and `Mod+Enter`
(composer / editor / game) contextual.

`resolve()` returns:

```js
{ matched: true, commandId: 'palette.open', command: { id, title, description, category, categoryLabel, scope, scopeLabel, priority },
  binding: 'Mod+K', combo: 'Mod+K', resolved: 'Meta+K', display: '⌘K', text: 'Cmd+K',
  scope: 'global', scopes: ['global'], editable: false,
  alternatives: [], suppressed: [] }
// unmatched: { matched:false, combo, resolved, reason: 'no-match'|'suppressed'|'invalid-combo'|'unmapped-event'|'invalid-input', suppressed }
// suppressed entries: { commandId, reason: 'editable'|'modal'|'repeat' }
```

`eventToCombo(event, { platform })` accepts a plain DOM-like object
(`{ key, code?, ctrlKey?, metaKey?, altKey?, shiftKey?, repeat?, isComposing? }`), maps shifted
symbols back to their base key (`?` → `Shift+/`), falls back to `event.code` for unmapped
layout keys, and returns a portable combo or `null`. Modifier-only/Dead/Process/composing
events return `null`; the caller should skip `event.defaultPrevented`.

## Conflict model (scope-aware)

Detected by `findConflicts(commandId, combo, { anyScope? })` (non-mutating),
`detectConflicts({ anyScope? })` (whole keymap) and inside `reassign` / `enable` /
`restoreCommand` / `restoreCategory`:

| Type | Trigger | Severity | Decisions |
| --- | --- | --- | --- |
| `duplicate` | another **enabled** command in the **same scope** has the same resolved combo | error | `replace`, `swap`, `cancel` |
| `overlap` | same key + same non-Shift modifiers in the same scope, differing only by Shift (e.g. `Mod+F` vs `Mod+Shift+F`) | error | `replace`, `swap`, `cancel` |
| `reserved` | combo is in the curated browser/OS reserved list for this platform | warning | `replace`, `cancel` |

- **Cross-scope reuse is not a conflict.** `Mod+Enter` = composer.submit / editor.run /
  game.play, and `Escape` = chat.stop / palette.close / modal.close coexist by design; focus
  priority decides. Pass `{ anyScope: true }` to `findConflicts`/`reassign`/`detectConflicts`
  to treat same-combo use in any other scope as a conflict (default keymap then reports the
  intentional cross-scope reuse, so treat that mode as opt-in diagnostics).
- Conflict shape: `{ id, type, severity, commandId, commandTitle, combo, resolved, scope,
  existingCommandId|null, existingCommandTitle|null, existingCombo|null, existingResolved|null,
  existingScope|null, decisions, message }`. `id` is deterministic
  (`duplicate:<command>:<existing>:<resolved>`).
- **Decisions** for `reassign(commandId, combo, { decision, anyScope? })`:
  - no conflict → applies immediately, `{ ok:true, changed:true, binding }`;
  - omitted decision → `{ ok:false, code:'conflict', requiresDecision:true, conflicts, conflict }`,
    no change;
  - `cancel` → `{ ok:false, code:'cancelled' }`, no change;
  - `replace` → binds the combo to the command and **clears the conflicting command(s)'
    bindings** (they stay enabled, unbound; `result.cleared` lists them). For reserved combos
    it simply binds anyway and the warning stays in `detectConflicts()`;
  - `swap` → allowed only with exactly one conflicting command and no reserved conflict:
    the other command receives the reassigned command's previous binding (which may be
    `null`, i.e. it becomes unbound); `result.swappedWith` names it. `swap` is not offered
    when multiple/reserved conflicts exist.
  - unknown decision → `{ ok:false, code:'invalid-decision' }`.
- `enable(commandId, { decision })`: when re-enabling a remembered binding that now conflicts,
  a decision is required; only `replace`/`cancel` apply (there is no alternative binding to
  swap). `replace` clears conflicting commands' bindings and enables this one.
- `restoreCommand` accepts `replace|swap|cancel`; `swap` is unavailable when the previous
  binding equals the default (no difference to exchange), when there are multiple conflicts
  or a reserved conflict. `restoreCategory` accepts `replace|cancel` only; conflicts with
  bindings outside the category are reported and `replace` clears those outside bindings.
- After `replace`/`swap` the candidate is re-verified; a decision that cannot leave a clean
  keymap returns `{ ok:false, code:'unresolved-conflict' | 'invalid-decision' }` unchanged.
- Constructor throws `ShortcutRegistryError` with `code:'conflicting-overrides'` and
  `.conflicts` when supplied overrides contain blocking conflicts (reserved warnings allowed).

## Mutations (all on `ShortcutRegistry`)

| Method | Result |
| --- | --- |
| `disable(id)` | disables, keeps remembered binding (`changed:false` if already disabled) |
| `enable(id, { decision? })` | re-enables; conflict-aware as above |
| `toggle(id, { decision? })` | enable or disable |
| `clear(id)` | unbinds (`binding:null`), command stays enabled; no-op if already unbound |
| `reassign(id, combo, { decision?, anyScope? })` | validates/normalises combo, binds, conflict-aware (does not change enabled state) |
| `restoreCommand(id, { decision? })` | restores one command's default binding + enabled, conflict-aware |
| `restoreCategory(categoryId, { decision? })` | restores every command in the category, conflict-aware |
| `restoreDefaults()` | clears all overrides; returns pristine defaults |

Unknown id → `{ ok:false, code:'unknown-command' }`; unknown category →
`{ ok:false, code:'unknown-category' }`; validation errors → `{ ok:false, code:'invalid-combo',
errors:[...] }`. `reassign` to the current binding, or `clear` on an unbound command, returns
`ok:true, changed:false`.

### Combo validation (`validateCombo(combo, { platform?, scope? })`)

- one non-modifier key, modifiers before it (`Mod+Shift+P`), no empty tokens (`Plus` is the
  `+` key), known keys/modifiers only, no repeated modifiers, no shifted symbols (`?`);
- with `scope`: `global` needs at least one of Mod / Control / Alt / Meta; non-global scopes
  reject bare/shift-only **printable** keys (letters, digits, punctuation, Space, Plus) but
  allow `Enter`, `Escape`, `Tab`, arrows, F-keys (so `Escape` in modal and `Shift+Enter` in
  composer validate).
- `normalizeCombo` / `resolveCombo` / `formatCombo` throw `ShortcutRegistryError('invalid-combo')`
  on malformed input. `formatCombo(combo, { platform, style })` supports `'text'`
  (`Cmd+Shift+P` / `Ctrl+Shift+P`), `'symbols'` (`⇧⌘P`, mac only) and `'display'`.

## Keymap export / import (versioned)

`exportKeymap({ exportedAt? })` → deterministic unless a timestamp is supplied:

```json
{
  "format": "shall-shortcut-keymap",
  "version": 1,
  "platform": "mac",
  "bindings": { "palette.open": "Mod+K", "...": "…", "game.restart": "Mod+Alt+R" },
  "disabled": ["theme.toggle"]
}
```

- `bindings` always contains **every** command id (portable combo or `null`); `disabled`
  lists disabled ids in catalog order; `exportedAt` is an ISO string only when passed.
- `registry.importKeymap(doc, { strict = false })` replaces this registry's overrides
  atomically for its own platform/device (the importing platform re-resolves `Mod`):
  - wrong format/version/platform, non-object `bindings`, non-array `disabled`, invalid or
    scope-invalid combos → `{ ok:false, code:'invalid-keymap', errors }`;
  - unknown command ids in `bindings`/`disabled` → warnings (skipped) unless `strict:true`,
    then `invalid-keymap`; `result.unknownCommands` lists them;
  - missing known ids fall back to platform defaults (forward compatible with older exports);
  - duplicate/overlap conflicts **within the imported keymap** →
    `{ ok:false, code:'conflicting-keymap', conflicts }`, no change; fix the document first;
  - reserved combos import successfully (a warning stays in `detectConflicts()`);
  - a keymap exported on another platform imports with a warning (`exported on mac; importing
    on windows`) and `Mod` follows the importing platform;
  - identity keymap (all defaults) → `ok:true, changed:false`.
- `ShortcutRegistry.fromKeymap(doc, { platform?, deviceId?, strict? })` builds a fresh registry
  from a document (throws `ShortcutRegistryError` with the result code on failure).
- Roundtrip is lossless: export → `JSON.parse(JSON.stringify(...))` → import → export deep-equals
  the original and `getState().commands` matches. No timestamps are required for determinism.
  This is JSON, not a file format/zip; persistence medium is the caller's choice.

## Live cheat sheet

`registry.cheatSheet({ query?, category?, scope?, includeDisabled = true, activeScopes?, editable = false })`
derives fresh data from current state on every call:

```js
{ format: 'shall-shortcuts-cheatsheet', version: 1, platform: 'mac', query: '',
  total, catalogTotal: 21, enabledCount, disabledCount, unboundCount, blockingConflictCount: 0,
  sections: [{ id: 'navigation', label: 'Navigation & palette', order: 10, count: 7,
    commands: [{ id: 'palette.open', title, description, category, categoryLabel, scope, scopeLabel,
      scopePriority, keywords, defaultBinding: 'Mod+K', binding: 'Mod+K', resolved: 'Meta+K',
      display: '⌘K', text: 'Cmd+K', enabled: true, bound: true, customized: false, isDefault: true,
      allowInInput: true, allowInModal: false, repeatable: false, available: null }] }],
  conflicts: [] }
```

- Sections follow category order and omit empty ones; commands stay in catalog order.
- `query` is case-insensitive, whitespace-separated AND across id/title/description/keywords/
  category label/scope label/binding/resolved/display/text (e.g. `"command palette"`,
  `"cmd+k"`).
- Disabled commands are included unless `includeDisabled:false`; disabled/unbound are flagged.
- With `activeScopes` (+ `editable`), each command gets `available: boolean` mirroring the
  resolve guards (scope active, enabled, bound, allowInInput, allowInModal); without it,
  `available` is `null`. `conflicts` is `detectConflicts()` output (blocking + reserved).
- Reassign/clear/disable/restore are reflected immediately on the next call — there is no
  cached sheet.

## Platform/device override persistence model

Preferences document (version 1), one entry per platform + device:

```json
{ "format": "shall-shortcut-preferences", "version": 1,
  "devices": [
    { "platform": "mac", "deviceId": "default", "overrides": { "palette.open": { "binding": "Mod+J" } } },
    { "platform": "mac", "deviceId": "external-keyboard", "overrides": { "sidebar.toggle": { "enabled": false } } },
    { "platform": "windows", "deviceId": "desktop", "overrides": { "chat.new": { "binding": "Mod+Alt+J" } } }
  ] }
```

- `createShortcutPreferences()` → empty document.
- Pure helpers (never mutate inputs): `setDeviceOverrides(prefs, { platform, deviceId = 'default',
  overrides })` (replaces that device's overrides; empty overrides remove the entry),
  `getDeviceOverrides(prefs, { platform, deviceId })` → entry or null,
  `listDeviceOverrides(prefs)`, `removeDeviceOverrides(prefs, { platform, deviceId })`,
  `validateShortcutPreferences(prefs)` → `{ ok, errors }`.
- `registryForDevice(prefs, { platform = detectPlatform(), deviceId = 'default' })` → registry
  with that device's overrides (or defaults). `saveRegistryForDevice(prefs, registry,
  { platform?, deviceId? })` → new preferences document (defaults to the registry's platform /
  deviceId, falling back to `'default'`).
- `serializePreferences(prefs)` → deterministic pretty JSON + trailing newline;
  `deserializePreferences(json)` → validated document. Both throw
  `ShortcutRegistryError('invalid-preferences')` on invalid input (corrupt JSON included).
- Preferences validation checks format/version/platform/device-id shape, override shape and
  combo validity for that platform, duplicate platform+device entries, and that overrides
  produce a conflict-free registry.
- `createShortcutPreferencesStore({ storage, key = 'shall.shortcuts.preferences.v1' })` is an
  optional adapter over any `localStorage`-like object (`getItem`/`setItem`). Methods: `load()`,
  `save(prefs)`, `loadRegistry({ platform?, deviceId? })`, `saveRegistry(registry, options)`.
  **The module never touches `localStorage`/`window` itself.** `load()` throws on corrupt
  stored JSON/schema — catch it and fall back to `createShortcutPreferences()`.
- Persisted overrides are portable (`Mod+J` saved on mac becomes Cmd+J on mac and Ctrl+J on
  windows when loaded for that platform).

## API surface (exports)

Constants: `SHORTCUT_COMMANDS`, `SHORTCUT_COMMAND_IDS`, `SHORTCUT_CATEGORIES`,
`SHORTCUT_SCOPES`, `PLATFORMS`, `RESERVED_COMBOS`, `DEFAULT_DEVICE_ID`,
`SHORTCUT_KEYMAP_FORMAT` (`'shall-shortcut-keymap'`), `SHORTCUT_KEYMAP_VERSION` (`1`),
`SHORTCUT_PREFERENCES_FORMAT`, `SHORTCUT_PREFERENCES_VERSION`, `SHORTCUT_STATE_FORMAT`,
`SHORTCUT_CHEATSHEET_FORMAT`, `SHORTCUT_PREFERENCES_KEY`.

Classes: `ShortcutRegistry`, `ShortcutRegistryError` (`code`, plus `errors`/`conflicts` when
relevant), factory `createShortcutRegistry(options)`.

Registry: getters `platform`, `deviceId`; `getState()`, `getOverrides()`, `getCommand(id)`,
`listCommands(filters)`, `listCategories()`, `findConflicts(id, combo, opts)`,
`detectConflicts(opts)`, `resolve(input, { scopes, editable })`, `disable`, `enable`, `toggle`,
`clear`, `reassign`, `restoreCommand`, `restoreCategory`, `restoreDefaults`, `exportKeymap`,
`importKeymap`, `static fromKeymap`, `cheatSheet`.

Combos/platform: `normalizeCombo`, `resolveCombo`, `validateCombo`, `formatCombo`,
`eventToCombo`, `isReservedCombo`, `normalizePlatform`, `platformFromUserAgent`,
`detectPlatform` (reads `process.platform`/`navigator` defensively; no DOM required),
`buildActiveScopes`.

Preferences: `createShortcutPreferences`, `validateShortcutPreferences`,
`listDeviceOverrides`, `getDeviceOverrides`, `setDeviceOverrides`, `removeDeviceOverrides`,
`registryForDevice`, `saveRegistryForDevice`, `serializePreferences`, `deserializePreferences`,
`createShortcutPreferencesStore`.

## Verification (evidence)

```
cd apps/local-runtime && node --test test/v62-shortcuts.test.js
# tests 30 · pass 30 · fail 0 · ~0.1–0.5 s (Node v24.15.0)
```

Coverage of the 30 cases: catalog stability/frozen ids; platform defaults conflict-free and
reserved-free on mac/windows/linux/other; `Mod` resolution; combo aliases, validation errors and
scope-aware bare-key rules; display formatting and event conversion; platform detection;
scope priority + editable/modal/repeat guards; disable/enable/toggle; reassign validation,
duplicate/overlap/reserved conflicts with replace/swap/cancel; cross-scope reuse and `anyScope`;
enable conflicts; restore one with decisions; restore category with replace/cancel; restore
defaults; deterministic export; JSON roundtrip on all four platforms; malformed import atomic
failures; unknown/missing ids, strict mode, cross-platform warning, reserved warning on import;
cheat-sheet grouping/filtering/live updates/`available`; snapshot isolation + listing/filters +
constructor validation; preferences per-platform/device isolation, save/load, validation;
preferences serialization and corrupt payload rejection; injected storage adapter.

Ad-hoc fuzz (not committed): 1,200 random operations across mac/windows asserted no blocking
conflicts after every step, export→import→export equality, and constructor roundtrip from
`getOverrides()` — all passed.

## Integration notes (files deliberately untouched)

1. **Wiring the dispatcher** — add one `keydown` listener and route to `registry.resolve`:

   ```js
   import { ShortcutRegistry, buildActiveScopes } from './shortcuts.js';

   const registry = new ShortcutRegistry({ platform: 'mac' }); // or registryForDevice(prefs, …)
   document.addEventListener('keydown', (event) => {
     if (event.defaultPrevented || event.isComposing) return;
     const editable = isEditableTarget(event.target);
     const match = registry.resolve(event, {
       scopes: buildActiveScopes({ focus: focusScope(), modalOpen: isModalOpen(), paletteOpen: isPaletteOpen() }),
       editable,
     });
     if (!match.matched) return;
     event.preventDefault();
     runCommand(match.commandId); // switch on stable ids
   });
   ```

   Keep the existing palette-input arrow/Enter handling ahead of the registry (or make them
   palette-scope commands); `resolve` is pure and cheap.
2. **Existing ad-hoc keydown handlers are still live and not rewired by this workstream** —
   `apps/local-runtime/src/v3-client.js` (`document.addEventListener('keydown', …)`: meta/ctrl+K
   palette toggle, meta/ctrl+B sidebar, meta/ctrl+N new chat, meta+alt+1/2/3 mode switch,
   Escape palette→modal→sidebar chain, meta+Enter send; palette input Enter) and
   `apps/local-runtime/src/shell.js` (modal Escape + focus trap, composer Enter send, other
   panels). Remove/short-circuit them **as one change** when wiring the registry, or both will
   fire. Integration deltas to decide in the UI:
   - `chat.new` default is `Mod+Alt+N` (old handler: meta/ctrl+N); `composer.focus` is
     `Mod+Alt+C` (new); `view.*` use `Mod+Alt+1/2/3` (old handler used those for simple /
     professional / command mode — old mode switching has no command id here);
     search is `Mod+Shift+F`, theme `Mod+Alt+T`, shortcut sheet `Mod+/`.
   - Old handler treated meta **or** ctrl as "meta" on all platforms; the registry resolves
     `Mod` by platform (Meta on mac, Control elsewhere).
   - `sidebar.toggle` has `allowInInput:false` (old handler fires even while typing); old
     Escape always closed sidebar, registry has no `sidebar.close` command (use
     `sidebar.toggle` on Escape in global? — it would fail global validation without a
     functional modifier; wire an explicit `modal.close` / `palette.close` or add a sidebar
     overlay scope command if needed).
   - Do not bind `Mod+N`, `Mod+T`, `Mod+W`, etc. by default (reserved); if the team wants the
     old `Mod+N`, `reassign('chat.new','Mod+N',{decision:'replace'})` produces a warning state.
3. **Cheat sheet rendering** — call `registry.cheatSheet({ activeScopes, editable })` on open;
   render `sections[].label` groups and each command's `display` + `title` (key cap styling),
   mark `disabled` / unbound / `available === false` and show `conflicts` warnings. Re-query on
   every change; do not cache.
4. **Persistence** — on boot: read your storage key → `deserializePreferences` (fallback to
   `createShortcutPreferences()` on error) → `registryForDevice(prefs, { platform, deviceId })`.
   On every successful mutation: `saveRegistryForDevice(prefs, registry)` →
   `serializePreferences` → write. Device id can be an opaque profile/keyboard id; no device
   auto-detection is included. No DB migration or HTTP API is added.
5. **Index export** — `apps/local-runtime/src/index.js` currently only exports `createApp`;
   add `export * from './shortcuts.js'` there (or import by path) if package-root consumers
   need the API. Tests import from `../src/shortcuts.js` directly.
6. **Registers/docs** — this worker was scoped to the three files above, so
   `ACCEPTANCE_REGISTER.md`, `CURRENT_CHECKPOINT.md`, `IMPLEMENTATION_PROGRESS.md`,
   `NEXT_ACTIONS.md` were not updated; the integrator should record the merge there.

## Limits / out of scope

- No UI rendering, no event listener, no HTTP route, no DB table/migration, no i18n of labels.
  Cheat-sheet data is provided; the panel is not built.
- Single-combo bindings only — no chord sequences (`G` then `I`), no mouse/gesture bindings.
- Conflicts are scope-aware by default: cross-scope reuse is intentional and resolved by focus
  priority, not reported. `anyScope:true` reports it but also flags the shipped defaults'
  intentional reuse (Escape / Mod+Shift+F), so it is diagnostics-only, not a state gate.
- Reserved combos are a curated, not exhaustive, list of browser/OS shortcuts per platform.
  After an explicit `replace` decision they stay in `detectConflicts()` as warnings.
- `swap` is unavailable for reserved conflicts, multi-conflict states, `enable`, category
  restore, and restore when the previous binding equals the default; callers get
  `{ ok:false, code:'invalid-decision' }`. `importKeymap` cannot resolve conflicts
  interactively — conflicting documents are rejected atomically with `conflicts`.
- `restoreCategory` conflicts with bindings outside the category require `replace` or
  `cancel`; `replace` clears those outside bindings.
- `exportedAt` is the only non-deterministic field and is opt-in. Keymaps are JSON documents;
  no file IO/download/upload helper is included.
- Device identity is an opaque caller-supplied string; there is no sync, merge or encryption.
- No persistence writes and no reading of `window`/`localStorage` inside the module;
  `detectPlatform` only reads `process.platform`/`navigator` defensively when no platform is
  passed.
- Browser-level behaviour (preventing the browser default for reserved combos, IME/dead keys,
  keyboard layouts beyond the `event.code` fallback) is wired by the caller and untested here.
