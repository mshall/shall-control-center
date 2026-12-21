# V6.2 Settings — canonical registry, search, deep links and visible-control inventory

**Status:** BUILT · UNIT_TESTED (isolated pure module; not merged; no HTTP/UI/persistence wiring)
**Branch:** `swarm/v62-settings-model` · **Base:** `b53ec3d` · **Date:** 2026-12-21
**Scope files (only these three changed):**
- `apps/local-runtime/src/settingsRegistry.js`
- `apps/local-runtime/test/v62-settings-registry.test.js`
- `docs/implementation/workstreams/v62-settings-inventory.md`

`apps/local-runtime/src/v3-client.js` and `apps/local-runtime/src/shell.js` were inspected read-only and are **not edited**. `v3-shell.js` was also read for the header/composer markup that `v3-client.js` binds. No shared file, migration, schema, existing doc, API route or UI was changed.

---

## Gap closed

V6.2 asks for searchable centralized Settings, canonical destinations for persistent configuration and quick in-context controls. At base `b53ec3d` the Settings view is one flat card grid in `v3-client.js` (lines 3745–3766) with:

- five theme buttons, two language buttons and three experience-mode buttons, each writing a different `localStorage` key;
- action buttons (diagnose, local-model sync, PWA install, reload), navigation links (classic dashboard, `/classic#settings`, `/classic#cost`, owner report), informational copy and duplicated permission status/revoke controls all mixed together;
- no section/setting search, no section/setting deep link, no reset/clear and no canonical default or scope model;
- a second, incompatible theme system in `shell.js` (`light/dark/navy/sand/forest`, key `shall-theme`) beside the v3 system (`system/light/dark/midnight/high-contrast`, key `shall.v3.theme`).

This workstream supplies the pure canonical model that the Lead can render and wire; it does not render or persist it.

**Counts:** 15 canonical sections · **59** setting definitions (9 `current`, 50 `proposed`) · **39** visible controls inventoried · **9** legacy link rules.

`validateSettingsRegistry()` returns `{ valid: true, errors: [] }` for the shipped data. Every section has at least one definition.

---

## Canonical sections (V6.2 order)

| # | Section id | Title | Current material found | Proposed canonical home |
|---|---|---|---|---|
| 1 | `general-desktop` | General & Desktop | Language buttons (`data-locale-set`), experience-mode buttons (`data-mode-set`), sidebar collapse, primary tabs, PWA install card | language, experience mode, primary tab, sidebar layout, install action |
| 2 | `appearance-accessibility` | Appearance & Accessibility | five Settings theme buttons, sidebar theme toggle, palette toggle, classic `#theme` select | `appearance.theme` plus motion, text size and density definitions; retire classic picker |
| 3 | `workspaces-projects` | Workspaces & Projects | Settings project count/readout, header project select, sidebar project list | default workspace/project, show archived, delete confirmation; selection stays in-context |
| 4 | `chat-composer` | Chat & Composer | composer execution mode, mode & permission guide, drafts (`shall.v3.draft.*`) | send-on-enter, default execution mode, autosave drafts |
| 5 | `keyboard-shortcuts` | Keyboard Shortcuts | no Settings UI today; shortcut/command ownership is w26 `shortcuts.js` | enablement, scheme and hint settings only; **do not duplicate w26 bindings** |
| 6 | `queue-execution` | Queue & Execution | composer Run now / backlog / schedule; classic Workforce operating-defaults readout | default queue mode, concurrency ceiling, parallel execution, auto recovery |
| 7 | `ai-models-agents` | AI Models & Agents | composer model select, Local models sync, classic Models tab, classic agent discovery | default model, independent review, discovered models, default agent, sync/discovery actions |
| 8 | `permissions-privacy-security` | Permissions Privacy & Security | Settings Permissions card, composer permission select/status/revoke, data & privacy copy | `permissions.mode`, capability ceiling, network access, diagnostics sharing, auto-lock |
| 9 | `integrations-plugins` | Integrations & Plugins | classic Integrations AI/Cloud provider cards, classic discovery links to agents | discovery consent, external content sharing, plugin update/unverified policy |
| 10 | `remote-control-devices` | Remote Control & Devices | Remote Control relay input, pairing profile, new pairing code, device revoke; classic Remote Access and Agents & Devices | relay URL, pairing profile default, pairing TTL, sensitive-action confirmation, keep-awake, device auto-revoke |
| 11 | `notifications-automations` | Notifications & Automations | classic Outcomes `Notifications` count / Mark all read | in-app and desktop notifications, completion alerts, automation confirmation |
| 12 | `code-game-studio` | Code & Game Studio | Game Studio and code workspace views exist; no current Settings controls | code isolation, verification command/auto-run, default game engine/platforms |
| 13 | `storage-backup-recovery` | Storage Backup & Recovery | classic Storage Integrations (Google Drive, off-device backups repository), backup evidence links | automatic backups, interval, retention |
| 14 | `usage-costs` | Usage & Costs | classic Cost tab, `/classic#cost` link, `/cost` slash command | additional spend ceiling ($0 default, restrict-only), paid API gate, warning threshold |
| 15 | `about-advanced` | About & Advanced | Diagnose Shall, owner report, hard-coded “V3.0 workspace shell” + Reload, classic-dashboard link | diagnostics, owner report, runtime build info/reload, log level, internal ids, experimental features |

---

## Registry API (all pure, synchronous, no imports/I/O)

### Constants

| Export | Purpose |
|---|---|
| `SETTINGS_SCHEMA_VERSION` | `1`; required on state documents. |
| `SETTINGS_SCOPES` | `['owner', 'workspace', 'project']`, broad → narrow. |
| `CANONICAL_SECTION_IDS` | frozen V6.2 section id list in order. |
| `SETTINGS_SECTIONS` | frozen `{ id, title, description, aliases, keywords }[]`. |
| `SETTINGS_DEFINITIONS` | frozen definition array (see fields below). |
| `SETTINGS_CONTROLS` | frozen 39-row visible-control inventory (same content as tables below). |
| `SETTINGS_LEGACY_LINKS` | frozen old-link/hash/slash-command rules. |

A setting definition has `id, sectionId, label, description, type, defaultValue, allowedScopes, status ('current'|'proposed'), keywords, aliases`, plus `options` (enum/multi-enum), `min/max` (integer), `maxLength/pattern` (string), `ranks` (restrict-only enum) and optional `sources` (`localStorage` key/prefix or other current source). `restrictOnly: true` marks a capability/permission ceiling. Supported types: `boolean`, `enum`, `integer`, `string`, `multi-enum`.

### Lookup and search

| Function | Behaviour |
|---|---|
| `normalizeSearchText(value)` | NFKD, lower-case, strip Latin diacritics and Arabic harakat, `&`→`and`, punctuation→single space; preserves Arabic letters. |
| `getSection(idOrTitleOrAlias)` | case/separator/alias-tolerant canonical section or `null` (`'theme'`→`appearance-accessibility`). |
| `getSetting(idOrAlias)` | canonical id/alias lookup or `null` (`'Theme'`, `'appearance-theme'`, `'shall.v3.theme'`→`appearance.theme`). |
| `getSectionSettings(section)` | definitions in declared order; unknown section→`[]`. |
| `getSectionControls(section)` | inventory rows targeting the section; unknown→`[]`. |
| `getDefaultSettings()` | plain `{ [settingId]: defaultValue }` map; array defaults copied. |
| `searchSettings(query, { sectionId?, kinds?, limit? })` | normalized, all-tokens-AND search over **sections + settings + controls**. Returns `{ kind, id, sectionId, title, description, settingId, score }[]`, max 200, default 50. Empty query→`[]`. Query tokens match by token prefix, compact token prefix (`"back up"`→`autoBackup`) or normalized phrase; ties are deterministic. Section names/keywords are also in setting/control haystacks, so a section query returns its settings/controls at lower score. Lexical only — no embeddings/stemming/fuzzy edit distance. |

### Scoped state, defaults and validation

State is JSON-serializable and immutable-by-convention; every mutator returns a new object:

```json
{
  "schemaVersion": 1,
  "owner": { "<ownerId>": { "<settingId>": "value" } },
  "workspace": { "<workspaceId>": { "<settingId>": "value" } },
  "project": { "<projectId>": { "<settingId>": "value" } }
}
```

| Function | Behaviour |
|---|---|
| `createSettingsState()` | fresh empty state. |
| `validateSettingValue(settingId, value)` | never throws; `{ valid, settingId, value(normalized), errors }`. Duplicate multi-enum items are invalid; valid arrays are returned in option order. |
| `setScopedValue(state, { settingId, scope, scopeId, value })` | new state; rejects unknown id, invalid/disallowed scope, missing/blank/over-256-char scopeId, invalid value, or a `restrictOnly` value above the default ceiling (`settings/elevation-not-allowed`). Trims scopeId. |
| `getScopedValue(state, { settingId, scope, scopeId })` | raw layer value or `undefined`. |
| `clearScopedValue(state, { settingId, scope, scopeId })` | clears one layer key; removes an empty bucket/scopeId; idempotent (no change returns the same reference). |
| `resetSetting(state, { settingId, scope?, scopeId? })` | omit scope → remove the setting from all layers/ids; scope only → remove it across that scope; scope+id → same as clear. `scopeId` without `scope` throws `settings/invalid-scope`. Reset means “stored override removed”; effective value falls back through inheritance/default. |
| `resetScope(state, { scope, scopeId? })` | clear all settings for one scope id or the whole scope (scope required). |
| `resetAllSettings(state?)` | fresh empty canonical state; original untouched. |
| `validateSettingsState(state)` | never throws; `{ valid, errors }` with `{ code, path, message, scope?, scopeId?, settingId? }`. Checks shape/schema, unknown keys/settings, allowed scopes, value validity and absolute `restrictOnly` ceiling. It cannot know ownership relationships, so cross-layer narrowing is enforced by resolution (below), not this static check. |
| `validateSettingsRegistry()` | never throws; checks section order/count, definition/control/legacy-link integrity, option/rank/default consistency, lookup-alias collisions and inventory field completeness. Shipped data is valid. |

`SettingsRegistryError` (name `SettingsRegistryError`) has stable `code` and `details`. Codes used: `settings/unknown-setting`, `settings/invalid-value`, `settings/invalid-scope`, `settings/scope-not-allowed`, `settings/scope-id-required`, `settings/elevation-not-allowed`, `settings/invalid-state`, `settings/invalid-context`, `settings/invalid-query`, `settings/unknown-section`, `settings/section-mismatch`, `settings/invalid-deep-link`.

### Effective scope inheritance (default → owner → workspace → project)

```text
resolveEffectiveSetting(state, { ownerId?, workspaceId?, projectId? }, settingId)
  → { settingId, value, defaultValue, source:{scope,scopeId}, clamped,
      restrictOnly, layers:[{ scope, scopeId, value, status }] }
resolveEffectiveSettings(state, context) → { [settingId]: detail }
getEffectiveValue(state, context, settingId) → detail.value
```

- Context ids are explicit; missing/`null` ids skip that layer — the module never guesses “the” owner/workspace/project. A non-string/blank supplied id throws `settings/invalid-context`.
- **Override settings** use the narrowest set layer; earlier allowed layers are `status:'overridden'`, the winning layer is `'applied'`, `source` is the winner (`{ scope:'default', scopeId:null }` if none).
- **`restrictOnly` settings** walk layers broad→narrow from the default ceiling. A layer is applied only if it is **no more permissive** than the running cap; otherwise `status:'elevation-blocked'` and the cap is unchanged. `clamped:true` records any blocked or scope-disallowed layer. Source is the narrowest applied layer (or default). Rules: boolean `false < true`; enum uses numeric `ranks`; integer lower is more restrictive; multi-enum must be a **subset** of the running cap.
- Layers in a scope not listed in `allowedScopes` are `'scope-not-allowed'` and ignored (setter would reject them; resolver defends against raw/imported state).
- **No owner/workspace/project layer can exceed the default ceiling**; even an owner cannot widen a `restrictOnly` setting. Raw imported state with an elevated value still resolves to the capped value and reports `clamped:true`; `validateSettingsState` flags it. Example: `usage.additionalSpendUsd` default `0` → all scopes can only keep `0`; `permissions.mode` default `auto` → narrower scopes can only confirm `auto` or narrow to `manual`; `permissions.allowedCapabilities` default `[read,propose,edit,test]` → any layer can only remove capabilities.
- Invalid stored values fail closed: resolution throws `settings/invalid-state`. Unknown extra keys are ignored by resolution (forward compatibility) but reported by `validateSettingsState`.
- **`full_admin` is not an option of `permissions.mode`.** Full Admin Access remains an explicit, expiring server grant created/revoked through the existing permission API and grant modal. The browser's `shall.v3.permission` value is a local hint only; the active grant is server-authoritative.

### Deep links and legacy migration

| Function | Behaviour |
|---|---|
| `buildSettingsHash({ sectionId?, settingId? })` | canonical `#settings[/<section-id>[/<setting-id>]]`; validates ids and section/setting compatibility; setting alone derives its section. Throws `SettingsRegistryError`. |
| `buildSettingsDeepLink({ sectionId?, settingId?, basePath='/v3' })` | `basePath + hash`; `basePath` must be empty or start with `/`; strips trailing slash. |
| `parseSettingsDeepLink(input)` | `null` if input is not a settings link. Otherwise `{ valid, error, sectionId, settingId, hash }`; accepts hashes, full URLs, bare `settings`, `?section=&setting=` query forms, percent-encoding, `#settings/<section>?setting=<id>` and bare setting-id convenience `#settings/appearance.theme`. Unknown/invalid targets return `valid:false` with `hash:null`; never throws. |
| `resolveLegacySettingsLink(input)` | `null` if unknown; else `{ matched:true, from, sectionId, settingId, hash, reason }` for old paths, full URLs, classic hash-only anchors and slash commands. |

| Legacy input | Canonical target | Note |
|---|---|---|
| `/classic#settings` | `#settings/integrations-plugins` | **Broken today**: link labelled “Providers & devices” in `v3-client.js:3755`, but `shell.js` has no `#settings` tab/panel. Providers → Integrations & Plugins; devices should be exposed under Remote Control & Devices. |
| `/classic#cost` | `#settings/usage-costs` | Existing classic `#cost` panel exists; link and `/cost` slash command work today. |
| `/classic#models` | `#settings/ai-models-agents` | Classic Models tab. |
| `/classic#integrations` | `#settings/integrations-plugins` | Classic Integrations tab. |
| `/classic#fleet` | `#settings/remote-control-devices` | Classic Agents & Devices tab; agent actions split to AI Models & Agents. |
| `/classic#workforce` | `#settings/ai-models-agents` | Classic Workforce tab. |
| `/classic#compose` | `#settings/chat-composer` | Classic Command Center compose tab. |
| `/status` | `#settings` | v3 slash command opens Settings. |
| `/cost` | `#settings/usage-costs` | v3 slash command currently jumps to `/classic#cost`. |

Hash-only classic anchors (`#cost`, `#models`, …) resolve as legacy aliases; `#settings` is deliberately **not** an alias so the canonical root is never hijacked.

### Current storage keys seen (read-only audit)

These are not migrated by this workstream; they are the wiring map.

| Current key / place | Related registry item | Notes |
|---|---|---|
| `shall.v3.locale` | `general.language` (current) | owner-only preference; v3 persists on every locale click. |
| `shall.v3.mode` | `general.experienceMode` (current) | visible in header, Settings and palette. |
| `shall.v3.primaryTab` | `general.primaryTab` (current) | last used primary tab; not a separate “landing page” concept. |
| `shall.v3.collapsed` | `general.sidebarCollapsed` (current) | desktop only. |
| `shall.v3.theme` | `appearance.theme` (current) | five v3 values; owner-only in the model. |
| `shall.v3.permission` | `permissions.mode` (current, partial) | stores auto/manual **and** a local full_admin hint; server grant remains authoritative. |
| `shall.v3.modelId` | `ai.defaultModel` (current) | empty = AUTO; catalog from `/api/v1/models`. |
| `shall.v3.relay` | `remote.relayUrl` (current) | read by Remote Control pairing links. |
| `shall.v3.draft.*` | `chat.autosaveDrafts` (current) | per project/conversation/tab drafts; enabled toggle proposed. |
| `shall.v3.project` | not a definition | ephemeral active project context; owned by Workspaces & Projects selection, not a persisted default. |
| `shall.v3.conversation.*`, `shall.v3.expanded`, `shall.v3.computeTokens` | not settings | per-project UI state / compute tokens; do not export or treat as preferences. |
| `shall-theme` (classic) | `appearance.theme` legacy overlap | different value set (light/dark/navy/sand/forest). Do **not** silently map; choose explicitly or default to System. |

Also read-only: `workforce_settings` contains nested `concurrency.*`, `automation.*` values (e.g. `independentCodeReview`, `providerFallback`) displayed read-only in classic Workforce. The registry does not migrate these; see integration notes.

---

## Visible-control inventory (current / proposed / rationale / redundant)

All rows below are also `SETTINGS_CONTROLS` in the module. Source references are line numbers at base `b53ec3d` and can shift after integration. Disposition is shown as a bold prefix in the Proposed column.

### A. v3 Settings view (`v3-client.js`) — 16 controls

| Control (id, source) | Current | Proposed → canonical target | Rationale | Redundant / overlap |
|---|---|---|---|---|
| `v3.settings.theme` — Appearance, five buttons (`v3-client.js:3751`) | `data-theme-set` buttons → `applyTheme()` writes `shall.v3.theme`. | **Relocate.** `appearance.theme` in Appearance & Accessibility; options from registry enum. | One owner for the colour-theme value set; searchable/deep-linkable. | Overlaps sidebar toggle and palette “Toggle theme”; keep them as shortcuts to this value. |
| `v3.settings.language` (`v3-client.js:3752`) | `data-locale-set` en/ar → `shall.v3.locale`. | **Relocate.** `general.language` in General & Desktop. | Personal language/direction is a general preference. | No second language control in v3. |
| `v3.settings.diagnose` — Diagnose Shall (`v3-client.js:3753,4241`) | `#v3-diagnose` runs `diagnoseShall()` live checks. | **Relocate.** About & Advanced → Diagnostics action (`diagnostics.run`). | A live action is not a preference. | None; may overlap health/status views. |
| `v3.settings.experience-mode` (`v3-client.js:3754`) | `data-mode-set` → `changeMode()`, `shall.v3.mode`. | **Relocate.** `general.experienceMode` in General & Desktop. | Persisted preference deserves a canonical section. | Duplicated by `#v3-mode-select` and three palette mode commands. |
| `v3.settings.workspace-readout` (`v3-client.js:3755`) | Project count + active project name, read-only. | **Relocate.** Workspaces & Projects defaults/policy; active selection stays in header/sidebar. | Readout is not a setting; stop duplicating active-context display. | Duplicates `#v3-project-select`, sidebar list and `shall.v3.project`. |
| `v3.settings.classic-link` — Classic dashboard (`v3-client.js:3755`) | Link to `/classic`. | **Relocate.** About & Advanced → Legacy dashboard link (`legacy.classicDashboard`), transitional. | Legacy navigation is not a setting. | Transitional mirror of classic link back to workspace. |
| `v3.settings.providers-devices-link` (`v3-client.js:3755`) | Link `/classic#settings`, labelled “Providers & devices”; **classic has no `#settings` tab**, so it selects no panel. | **Split.** Canonical deep links: `integrations-plugins` for providers, `remote-control-devices` for devices. | Fixes a broken legacy deep link and matches section split. | Overlaps classic Integrations and Agents & Devices tabs. |
| `v3.settings.cost-link` — Cost & governance (`v3-client.js:3756`) | Link `/classic#cost`; the classic panel exists. | **Relocate.** Usage & Costs (`legacy.cost`); canonical deep link. | Costs belong under Usage & Costs, not privacy. | Overlaps classic Cost tab and `/cost` command. |
| `v3.settings.data-privacy-copy` (`v3-client.js:3756`) | Static SQLite/remote-access/export/backup paragraph + cost link. | **Split.** Permissions Privacy & Security data boundaries; backups → Storage; cost → Usage & Costs. | One card mixes privacy, backup and cost content. | Duplicates Remote Control/classic copy. |
| `v3.settings.permissions-badge` (`v3-client.js:3757`) | Badge shows Auto/Manual/Full Admin + grant scope/expiry. | **Relocate.** `permissions.mode` + separate explicit-grant card in Permissions Privacy & Security. | Show effective state/source; grant stays read from permission API. | Duplicates `#v3-permission-status` in composer. |
| `v3.settings.permissions-revoke` — Revoke access (`v3-client.js:3757,3763`) | `#v3-settings-revoke-permission` → `revokePermissionGrant()`. | **Unify.** Permissions Privacy & Security active grant → Revoke; shared handler with composer. | One revocation flow avoids divergent UX. | Duplicates `#v3-permission-revoke`. |
| `v3.settings.local-models-sync` (`v3-client.js:3758,3764`) | `#v3-sync-local-models` → POST `/api/v1/models/sync-local`, refresh composer list. | **Relocate.** AI Models & Agents → Local models → Sync installed local models (`ai.syncLocalModels`). | A model-catalog action belongs with AI Models & Agents. | No duplicate button; feeds the catalog read by `#v3-model`. |
| `v3.settings.pwa-install` (`v3-client.js:3759,3765`) | Hidden install card shown on `beforeinstallprompt`; button calls browser prompt. | **Relocate.** General & Desktop → Install app (`general.installApp`). | Desktop app installation is not an appearance preference. | No other install control in v3. |
| `v3.settings.owner-report` (`v3-client.js:3760`) | Link `/reports/owner` in new tab. | **Relocate.** About & Advanced → Owner report (`about.ownerReport`). | Print snapshot is reference material, not a preference. | No other v3 link; report content overlaps health summaries. |
| `v3.settings.build` — This build + Reload (`v3-client.js:3760`) | Hard-coded “V3.0 workspace shell” + `#v3-reload` (`location.reload()`). | **Relocate.** About & Advanced → runtime-derived build info + Reload workspace; remove stale hard-coded version. | Build identity/reload are About/Advanced concerns. | Reload duplicates browser refresh. |
| `v3.settings.mode-permission-guide` (`v3-client.js:3762`) | Static `MODE_HELP` grid mixing ask…autonomous and permission explanations. | **Split.** Execution-mode guidance → Chat & Composer; grant guidance → Permissions Privacy & Security. | One guide cannot sit in one canonical section; drift from real controls. | Duplicates composer mode labels and Permissions card copy. |

### B. v3 quick controls outside Settings (`v3-client.js` + `v3-shell.js`) — 13 controls

| Control (id, source) | Current | Proposed → canonical target | Rationale | Redundant / overlap |
|---|---|---|---|---|
| `v3.quick.theme` — sidebar toggle + palette command (`v3-shell.js:60; v3-client.js:3810,4376`) | Toggles light/dark and writes `shall.v3.theme`; palette does the same via `applyTheme()`. | **Keep in context.** Quick actions on `appearance.theme`; use shared command. | Quick switching useful; duplicate value logic drifts. | Redundant with Settings theme buttons and with each other. |
| `v3.quick.experience-mode` — header select + palette (`v3-shell.js:74; v3-client.js:3806,4386`) | `#v3-mode-select` / three palette entries call `changeMode()`, write `shall.v3.mode`. | **Keep in context.** Select backed by `general.experienceMode`. | Frequent navigation action. | Duplicates Settings mode buttons; select and palette mirror each other. |
| `v3.quick.project-switcher` — header select + sidebar project list (`v3-shell.js:53,80; v3-client.js:4387,4391`) | Both call `selectProject()`, write `shall.v3.project`; server `active_project` not used by browser. | **Keep in context.** Both share one handler; Workspaces & Projects owns defaults/confirmation policy. | Project context must stay one click away. | Header select, sidebar list and Settings readout mirror one project; remove Settings readout. |
| `v3.quick.composer-execution-mode` — `#v3-mode` (`v3-shell.js:98; v3-client.js:4387`) | Per-prompt select, ask…autonomous, sent with prompt; not persisted. | **Keep in context.** Authoritative per-prompt choice; `chat.defaultExecutionMode` only initial default. | Execution mode is a per-message decision. | Overlaps Settings mode-guide copy only. |
| `v3.quick.composer-model` — `#v3-model` (`v3-shell.js:103; v3-client.js:4544-4546,4554-4559`) | AUTO + configured models; writes `shall.v3.modelId` on change. | **Keep in context.** Quick picker for `ai.defaultModel` (empty = AUTO). | Frequent composer action; already persisted. | No duplicate; reads catalog refreshed by Local models sync. |
| `v3.quick.composer-permission-mode` — `#v3-permission` + status text (`v3-shell.js:106,111; v3-client.js:4488-4541`) | Select offers auto/manual/full_admin; full_admin opens grant modal; status shows grant scope/expiry. | **Keep in context.** auto/manual ↔ `permissions.mode`; full_admin stays explicit grant action. | Permission state must be visible at point of use; registry must not make full_admin sticky. | Status text duplicates `#v3-permission-status` and Settings badge. |
| `v3.quick.composer-permission-revoke` — `#v3-permission-revoke` (`v3-shell.js:112; v3-client.js:4536,4541`) | Calls `revokePermissionGrant()` from composer bar. | **Unify.** Same revoke command/handler as Permissions Privacy & Security. | Revocation must be fast and consistent. | Duplicates `#v3-settings-revoke-permission`. |
| `v3.quick.composer-queue-mode` — `#v3-queue-mode`, `#v3-schedule-at` (`v3-shell.js:120-121; v3-client.js:4388`) | Reveals schedule row/date; per-prompt dispatch. | **Keep in context.** Per-prompt dispatch authoritative; `queue.defaultMode` supplies initial choice. | Dispatch is a per-message choice. | No other queue-mode UI. |
| `v3.quick.sidebar-collapse` — `#v3-collapse` (`v3-shell.js:43; v3-client.js:4373`) | Toggles collapsed class, writes `shall.v3.collapsed` on desktop. | **Keep in context.** Backed by `general.sidebarCollapsed`. | Frequent layout action; persisted preference discoverable in General & Desktop. | No second collapse control. |
| `v3.quick.primary-tabs` — Chat/Code/Game Studio (`v3-shell.js:50; v3-client.js:344`) | `switchPrimaryTab()` writes `shall.v3.primaryTab`. | **Keep in context.** Navigation tabs; `general.primaryTab` = last used, not a second landing default. | Navigation stays direct. | Mirrors existing views. |
| `v3.quick.remote-relay` — relay input + Save (`v3-client.js:1096,3917`) | `#v3-relay-base` + `#v3-save-relay` write `shall.v3.relay`; pairing reads it. | **Keep.** Remote Control & Devices uses `remote.relayUrl`. | Already a local preference used by QR/pairing links. | No duplicate input. |
| `v3.quick.remote-pairing` — profile + New pairing code + Copy URL (`v3-client.js:1101-1104,1121-1133`) | `#v3-pair-profile` read when creating a short-lived single-use code/QR. | **Keep in context.** Per-pairing profile choice; `remote.defaultPairingProfile` is an initial, restrict-only default. | Per-session authority must not be silently raised by a stored default. | Settings should not duplicate per-pairing control. |
| `v3.quick.remote-device-revoke` — Revoke all / per-device (`v3-client.js:1113`) | Revokes device sessions in Remote Control view. | **Unify.** Trusted-device actions in Remote Control & Devices; same action as classic. | Revocation is an action on device records, not a preference. | Classic Agents & Devices has a separate device revoke. |

### C. Classic dashboard (`shell.js`) — 10 controls

| Control (id, source) | Current | Proposed → canonical target | Rationale | Redundant / overlap |
|---|---|---|---|---|
| `shell.classic-theme` — `#theme` (`shell.js:215,532-537`) | Five classic themes light/dark/navy/sand/forest → `shall-theme`; values differ from v3 enum. | **Retire.** Use `appearance.theme`; on first v3 visit choose explicitly or default System; no silent mapping of unknown palettes. | Two incompatible theme systems make appearance non-authoritative. | Fully redundant with v3 theme controls and key. |
| `shell.models-tab` — Models (`shell.js:204,344-362`) | Local model catalog, search/discovery, quick picks, actions. | **Relocate.** AI Models & Agents models list/actions; discovery stays explicit. | One canonical section for model configuration. | Overlaps Local models sync and AI Models & Agents definitions. |
| `shell.integrations-agent-discovery` (`shell.js:397-407`) | Relabelled “Settings → AI Agents …”; Discover, Save selected, Refresh; found agents never enabled until save. | **Relocate.** AI Models & Agents → Agents discovery actions (`ai.discoverAgents`). | Heading itself says Settings → AI Agents. | Overlaps classic Fleet agents and v3 Agents view. |
| `shell.integrations-providers` (`shell.js:409-414`) | AI Providers + Cloud Providers connect/sign-in cards. | **Relocate.** Integrations & Plugins → Providers. | Provider connections are integrations. | No v3 duplicate; shares provider state. |
| `shell.integrations-remote` (`shell.js:415-416`) | Remote Access card inside classic Integrations. | **Relocate.** Remote Control & Devices relay/pairing section. | Remote access is hidden from its canonical device/security home. | Duplicates v3 Remote Control view. |
| `shell.integrations-storage` (`shell.js:417-418,1858-1866`) | Storage integrations: Google Drive, encrypted backups repo status. | **Split.** Storage Backup & Recovery → destination status; connections → Integrations & Plugins. | Backups and schedules belong together; connection status is integration. | No v3 settings equivalent yet. |
| `shell.fleet-devices` — Agents & Devices (`shell.js:387-394,699`) | Bootstrap standard org, Reload, New pairing code, Revoke device mixed in one tab. | **Split.** Agent-org actions → AI Models & Agents; pairing/revocation → Remote Control & Devices. | One tab mixes two canonical sections. | Duplicates v3 Remote Control pairing and revoke. |
| `shell.cost-tab` — Cost (`shell.js:436-448`) | Spend posture, AWS budget alarm, provider spend classes; `/classic#cost` works. | **Relocate.** Usage & Costs spend posture, ceiling, threshold; AWS alarm stays read-only evidence. | Canonical home for the $0 ceiling and costs. | Overlaps `/classic#cost` and `/cost`; unify destination. |
| `shell.workforce-defaults` (`shell.js:1930-1945,2046-2090`) | Read-only concurrency/automation defaults + role→LLM assignment selects. | **Split.** Queue & Execution for concurrency limits; AI Models & Agents for assignment/review preferences; render editable persisted values from registry. | Existing workforce settings lack a canonical settings home. | Workforce overview duplicates values that should come from one registry. |
| `shell.outcomes-notifications` (`shell.js:425-430`) | Outcomes tab: notification count + Mark all read. | **Relocate.** Notifications & Automations preferences + mark-all-read action. | Notification controls buried in delivery metrics. | No v3 duplicate; overlaps Outcomes dashboard. |

---

## Tests and evidence

Run from this worktree (relative path; Node 22+):

```text
node --test apps/local-runtime/test/v62-settings-registry.test.js
→ tests 17, pass 17, fail 0, skipped 0 (exit 0)

node --test apps/local-runtime/test/*.test.js
→ tests 184, pass 184, fail 0, skipped 0 (exit 0, ~9 s)
```

The new test file covers: canonical 15-section order/titles and definition coverage; registry integrity/counts/frozen data; normalized lookup and search (case, accents, punctuation, `&`, Arabic, compact tokens, AND semantics, filters, limits, deterministic ranking); defaults + every value type and rejection path; immutable set/get/clear; reset one layer/scope/setting/everything; explicit-context default→owner→workspace→project inheritance and provenance; `restrictOnly` ceiling rejection at write, narrower-vs-broader clamping for bool/enum/int/multi-enum, and defence against raw imported elevation/scope bypass; state/registry validators; canonical deep-link build/parse/error cases; every legacy-link rule; and the complete 39-control inventory's required `current`/`proposed`/`rationale`/`redundant` fields and target validity.

Evidence label: **BUILT · UNIT_TESTED** (pure module, synthetic fixtures, no server started, no browser/UI verification, no live data).

## Integration notes for Lead (NOT implemented in this workstream)

1. **Serve/import the module.** `v3-client.js` is served as text at `/v3/client.js` from `app.js` (`const V3_CLIENT = readFileSync(...)`; `app.get('/v3/client.js', ...)`). Add an equivalent no-cache `text/javascript` route for `/v3/settingsRegistry.js` (read `./settingsRegistry.js`), then `import { ... } from './settingsRegistry.js'` in `v3-client.js`. No import/route was added here because shared files are outside scope. Do not bundle it by copy-pasting values. Node can import the file directly.
2. **Hash routing is the main wiring point.** Today `state.view = (location.hash.slice(1) || 'chat')` and `setView()` does `history.replaceState(null, '', '#' + view)`; `#settings/appearance-accessibility/appearance.theme` therefore falls back to chat. Intercept hashes whose first segment is `settings`, derive `view='settings'`, call `parseSettingsDeepLink(hash)` (then `resolveLegacySettingsLink` for old links), store the target section/setting, render Settings, scroll/focus the target, and only then normalise the hash with `buildSettingsHash`. Handle initial load, hashchange/back-forward and all `setView('settings')` callers so the deep link is not immediately overwritten by `#settings`.
3. **Replace broken legacy navigation.** `href="/classic#settings"` (`v3-client.js:3755`) has no matching classic tab/panel: `shell.js:showTab()` simply toggles every `.panel` off and `loaded['settings']` is undefined. Rewrite to canonical section links (providers → `integrations-plugins`, devices → `remote-control-devices`) or render the new Settings view directly. `/classic#cost` and `/cost` can continue to redirect through `resolveLegacySettingsLink()` to `#settings/usage-costs`.
4. **Render from definitions, not copies.** Build the 15-item Settings navigation from `SETTINGS_SECTIONS`; render section controls from `getSectionSettings(sectionId)` (options/defaults/labels/description/status) and use `searchSettings()` for the search surface. Use `getSectionControls()` for a “where did this go?” audit banner if helpful. `buildSettingsHash`/`buildSettingsDeepLink` are the only link builders; `parseSettingsDeepLink` is the only parser.
5. **State adapter and explicit ids.** Persist the `createSettingsState()` document (or derive layers from existing storage) through one adapter. Current v3 preferences are browser-local; map them to the **owner** layer for now, or document a device layer outside this model. Pass explicit `{ ownerId, workspaceId, projectId }` from verified session/workspace services (the lifecycle service's owner-scoped workspace/project ids). Never guess the first owner/workspace/project and never take ids solely from unverified request fields; the registry does not enforce DB ownership, project↔workspace relationships or foreign keys. A missing id in context simply skips that layer — by design.
6. **Keep permission grants authoritative.** Do not write `full_admin` into `permissions.mode` or any stored settings state. `setScopedValue` rejects `full_admin` as an invalid option; `permissions.mode` allows only `manual`/`auto` and is `restrictOnly`. Continue to use the existing `/api/v1/permissions/grants` create/revoke endpoints and expiring grant modal; compose displayed permission from `permissions.mode` **plus** the server's active grant. On revocation, clear the local hint/full-admin state as today. The registry is a policy ceiling for stored defaults; it is not enforcement — the policy engine and permission service still decide actual execution, and `$0-additional-spend`/grant/classification gates remain in force.
7. **Quick controls share one command path.** Update the sidebar/palette theme actions, header experience-mode select, sidebar collapse, composer model/permission/queue controls and project picker to read/write through the same adapter/registry-backed owner layer rather than separate `localStorage.setItem` calls. Keep them in context (the inventory's `keep-in-context` rows); avoid adding a second persisted value with different semantics. In particular the palette theme toggle currently only flips `dark`/`light`; decide whether it restores the previous explicit preference or switches to a named option, but it must use `appearance.theme`.
8. **Retire classic duplication carefully.** `shell.js` classic `#theme` uses a different value set and `shall-theme` key. Do not auto-convert navy/sand/forest to the v3 enum; offer an explicit choice or fall back to System on first v3 visit. When classic Models/Cost/Integrations/Devices tabs retire or redirect, point each old hash at the mapped canonical section above so bookmarks keep working. `/classic#settings` needs a rewrite rule, not just a tab rename.
9. **Keyboard Shortcuts ownership.** Do not mirror key bindings in this registry. w26 (`shortcuts.js` command registry) remains the source of truth for bindings. Use `keyboard.enabled`, `keyboard.scheme`, `keyboard.showHints` only for settings-level enablement/presentation and deep-link the Keyboard Shortcuts section to the shortcut editor once available. Coordinate the section title and command ids with w26.
10. **Mapping existing workforce settings.** `workforce_settings` has nested `concurrency` and `automation` documents (defaults include `concurrency.ceiling: 20`, `automation.independentCodeReview: true`, `providerFallback: 'eligible_only'`). This workstream did not migrate or overwrite them; definitions such as `queue.maxConcurrency`, `queue.parallelExecution`, `ai.independentReview` are proposed flat canonical names and may need an adapter mapping rather than blind replacement. Do not write `workforce_settings` keys from `WorkforceService.setSetting` accidentally; keep ownership explicit.
11. **Persistence/schema not added.** No migration, table or route was created. If state is stored in SQLite/JSON, validate on read/import with `validateSettingsState()` and surface its error paths; reject elevated/restricted values. Resolution already fails closed on invalid stored values and clamps elevated raw values, but a clean import should be rejected, not silently repaired.
12. **Search UI expectations.** `searchSettings()` returns up to 50 results by default across sections, settings and control inventory rows. Each result has `kind` (`section`/`setting`/`control`), `id`, `sectionId`, `settingId` (target for controls/definitions, null for sections) and `title`/`description`/`score`. Group by `sectionId`; clicking a setting result should use `buildSettingsHash({ sectionId, settingId })`, clicking a control result should target its `settingId` if present or its section landing link otherwise.

## Limits / deliberately not done

- No HTTP API, route, browser wiring, UI markup/rendering, screenshot/visual QA or live-server test. The module is pure and only unit-tested.
- No persistence/migration, schema/table change, `localStorage` rewrite, or migration of existing values (including classic theme values and workforce nested settings).
- Definitions/settings marked `proposed` are design proposals, not observed current behavior. `current` marks only an existing stored preference/related existing state identified above; even those may need UI wiring to become canonical.
- `restrictOnly` is enforced for stored registry state/defaults and raw state resolution. It is **not** a substitute for the policy engine, permission grants, ADR-004 spending authorization, classification gates or any existing server-side enforcement. `full_admin` grants remain explicitly outside this registry.
- Scope relationships (owner↔workspace↔project, existence, archive status) are not validated by this pure module; callers must pass explicit ids already verified by the relevant owner-scoped service. Missing context ids skip those layers; the module never guesses.
- Search is deterministic lexical search only (no stemming, typo/edit-distance fuzziness, embeddings or semantic ranking); section context is included in haystacks, so broad queries can return low-scored section siblings. `limit` max is 200.
- Control inventory source line numbers are from base `b53ec3d` and will need care after merge; `v3-client.js`/`shell.js` were not edited here.
- Existing full-suite skips: this workstream's targeted + full local-runtime runs reported 0 skipped. No packages or repository-wide test suite was run beyond `apps/local-runtime/test/*.test.js`.
- Tests use synthetic ids/values only; no customer data, live database or secret was read or modified.
